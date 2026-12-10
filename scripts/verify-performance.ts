/* eslint-disable no-await-in-loop, promise/avoid-new -- Sequential benchmark requests per virtual user and process/socket bridging. */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { Pool } from "pg";

import { addCalendarDays } from "../src/calendar";
import { createDatabase } from "../src/server/database";
import { migrate } from "../src/server/migrate";
import { provisionAccounts } from "../src/server/provision";
import { summarizeLatencies } from "./performance-metrics";
import type { LatencySummary } from "./performance-metrics";
import {
  allocatePort,
  cookieFrom,
  invokeServerFn,
  loadProductionServerFunctionIds,
  readAt,
  readStringAt,
  stopChildProcessGroup,
} from "./server-fn-client";
import type { ServerFnEndpoint, ServerFunctionName } from "./server-fn-client";

const DEFAULT_DURATION_SECONDS = 300;
const DEFAULT_ENTRIES_PER_HABIT = 10_000;
const DEFAULT_HABITS_PER_USER = 10;
const DEFAULT_USERS = 10;
const DEFAULT_WARMUP_SECONDS = 5;
const DEFAULT_THINK_MS = 50;
const HISTORY_SEED_DAYS = 500;
const SEED_ENTRY_AMOUNT = 5;
const PRIMARY_DAILY_TARGET = 60;
const MINUTES_ENTRY_MAXIMUM = 60;
const COUNTS_ENTRY_MAXIMUM = 500;
const ALL_WEEKDAYS_MASK = 127;
const SERVER_POLL_INTERVAL_MS = 50;
const SIGN_IN_THROTTLE_LIMIT = 10;
const TARGET_RESPONSE_P95_MS = 1000;
const SLOTS_PER_CYCLE = 10;
const READ_SLOTS_COUNT = 7;
const REMINDER_EVERY_HABIT_CYCLES = 10;
const SERVER_READY_TIMEOUT_MS = 25_000;
const WORKER_IP_OFFSET = 11;
const OTHER_PARTICIPANT_IP = "198.51.100.51";
const MANAGER_IP = "198.51.100.52";
const ANON_IP = "198.51.100.50";
const DISABLED_AUTH_IP = "198.51.100.53";
const THROTTLE_IP = "198.51.100.54";

interface Options {
  durationSeconds: number;
  entriesPerHabit: number;
  habitsPerUser: number;
  users: number;
  warmupSeconds: number;
  thinkMs: number;
  outputPath?: string;
}

interface SeededHabit {
  id: string;
  version: number;
  reminderOn: boolean;
}

interface WorkerContext {
  email: string;
  ip: string;
  cookie: string;
  accountDate: string;
  habits: SeededHabit[];
}

interface ActiveEntry {
  habitId: string;
  entryId: string;
  version: number;
}

interface MetricCollector {
  record: (
    kind: "read" | "write",
    operation: string,
    elapsedMs: number
  ) => void;
  recordError: (message: string) => void;
}

interface StepContext {
  endpoint: ServerFnEndpoint;
  worker: WorkerContext;
  recordMetrics: boolean;
  collector: MetricCollector;
}

const parseWholePositiveArg = (
  raw: string | undefined,
  fallback: number,
  name: string,
  allowZero = false
): number => {
  if (raw === undefined) {
    return fallback;
  }
  const value = Number(raw);
  const minimum = allowZero ? 0 : 1;
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`--${name} must be an integer >= ${minimum}; got ${raw}.`);
  }
  return value;
};

const parseCliOptions = (): Options => {
  const { values } = parseArgs({
    options: {
      "duration-seconds": { type: "string" },
      "entries-per-habit": { type: "string" },
      "habits-per-user": { type: "string" },
      users: { type: "string" },
      "warmup-seconds": { type: "string" },
      "think-ms": { type: "string" },
      output: { type: "string" },
    },
    strict: true,
  });
  return {
    durationSeconds: parseWholePositiveArg(
      values["duration-seconds"],
      DEFAULT_DURATION_SECONDS,
      "duration-seconds"
    ),
    entriesPerHabit: parseWholePositiveArg(
      values["entries-per-habit"],
      DEFAULT_ENTRIES_PER_HABIT,
      "entries-per-habit"
    ),
    habitsPerUser: parseWholePositiveArg(
      values["habits-per-user"],
      DEFAULT_HABITS_PER_USER,
      "habits-per-user"
    ),
    users: parseWholePositiveArg(values.users, DEFAULT_USERS, "users"),
    warmupSeconds: parseWholePositiveArg(
      values["warmup-seconds"],
      DEFAULT_WARMUP_SECONDS,
      "warmup-seconds",
      true
    ),
    thinkMs: parseWholePositiveArg(
      values["think-ms"],
      DEFAULT_THINK_MS,
      "think-ms",
      true
    ),
    outputPath: values.output,
  };
};

const roundSummary = (summary: LatencySummary): LatencySummary => ({
  count: summary.count,
  min: Number(summary.min.toFixed(2)),
  p50: Number(summary.p50.toFixed(2)),
  p95: Number(summary.p95.toFixed(2)),
  p99: Number(summary.p99.toFixed(2)),
  max: Number(summary.max.toFixed(2)),
});

const sleep = async (ms: number): Promise<void> => {
  if (ms <= 0) {
    return;
  }
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
};

const signInAccount = async (
  endpoint: ServerFnEndpoint,
  email: string,
  password: string,
  ip: string
) => {
  const start = performance.now();
  const response = await fetch(`${endpoint.baseURL}/api/auth/sign-in/email`, {
    method: "POST",
    headers: {
      origin: endpoint.trustedOrigin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      "x-forwarded-for": ip,
    },
    body: JSON.stringify({ email, password }),
  });
  await response.text();
  const elapsedMs = performance.now() - start;
  if (response.status !== 200) {
    throw new Error(`Expected 200 signing in ${email}, got ${response.status}`);
  }
  return {
    cookie: cookieFrom(response),
    setCookieHeaders: response.headers.getSetCookie(),
    elapsedMs,
  };
};

const seedWorkload = async (
  pool: Pool,
  options: Options,
  trustedOrigin: string,
  secret: string,
  password: string
) => {
  const seedStart = performance.now();
  const database = createDatabase(pool);
  const accounts = [
    ...Array.from({ length: options.users }, (_, index) => ({
      name: `Perf Participant ${index + 1}`,
      email: `perf-${index + 1}@example.test`,
      password,
      role: "participant",
      timezone: "Asia/Bangkok",
    })),
    {
      name: "Perf Cross Participant",
      email: "perf-other@example.test",
      password,
      role: "participant",
      timezone: "Asia/Bangkok",
    },
    {
      name: "Perf Program Manager",
      email: "perf-manager@example.test",
      password,
      role: "program-manager",
    },
  ];
  await provisionAccounts(
    database,
    { baseURL: trustedOrigin, secret, production: true, proxy: "cloud-run" },
    accounts
  );

  const dateResult = await pool.query<{ account_date: string }>(
    `SELECT to_char(clock_timestamp() AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD') AS account_date`
  );
  const accountDate = dateResult.rows[0]?.account_date;
  if (accountDate === undefined) {
    throw new Error("Could not resolve Asia/Bangkok account date.");
  }
  const startDate = addCalendarDays(accountDate, -HISTORY_SEED_DAYS);

  const templateIds: string[] = [];
  for (let index = 0; index < options.habitsPerUser; index += 1) {
    const id = randomUUID();
    const unit = index % 2 === 0 ? "minutes" : "counts";
    await pool.query(
      `INSERT INTO activity_template (id, name, description, unit, entry_minimum, entry_maximum)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        id,
        `Perf ${unit === "minutes" ? "Study" : "Practice"} ${index + 1}`,
        `Benchmark template ${index + 1}`,
        unit,
        1,
        unit === "minutes" ? MINUTES_ENTRY_MAXIMUM : COUNTS_ENTRY_MAXIMUM,
      ]
    );
    templateIds.push(id);
  }

  const userRows = await pool.query<{ id: string; email: string }>(
    `SELECT id, email FROM "user" WHERE role = 'participant' ORDER BY email`
  );
  const userIdsByEmail = new Map(
    userRows.rows.map((row) => [row.email, row.id])
  );

  const otherId = userIdsByEmail.get("perf-other@example.test");
  const [firstTemplateId] = templateIds;
  if (otherId === undefined || firstTemplateId === undefined) {
    throw new Error("Expected seeded accounts and templates.");
  }
  const otherHabitId = randomUUID();
  await pool.query(
    `INSERT INTO habit (id, participant_id, template_id, start_date) VALUES ($1, $2, $3, $4)`,
    [otherHabitId, otherId, firstTemplateId, startDate]
  );
  await pool.query(
    `INSERT INTO goal_revision (id, habit_id, effective_from, daily_target, weekday_mask) VALUES ($1, $2, $3, $4, $5)`,
    [
      randomUUID(),
      otherHabitId,
      startDate,
      PRIMARY_DAILY_TARGET,
      ALL_WEEKDAYS_MASK,
    ]
  );
  await pool.query(
    `INSERT INTO activity_entry (id, habit_id, activity_date, amount) VALUES ($1, $2, $3, $4)`,
    [
      randomUUID(),
      otherHabitId,
      addCalendarDays(accountDate, -1),
      SEED_ENTRY_AMOUNT,
    ]
  );

  await Promise.all(
    Array.from({ length: options.users }, async (_, userIndex) => {
      const email = `perf-${userIndex + 1}@example.test`;
      const participantId = userIdsByEmail.get(email);
      if (participantId === undefined) {
        throw new Error(`Missing participant ${email}`);
      }
      for (
        let habitIndex = 0;
        habitIndex < options.habitsPerUser;
        habitIndex += 1
      ) {
        const habitId = randomUUID();
        const templateId = templateIds[habitIndex];
        if (templateId === undefined) {
          throw new Error(`Missing template at index ${habitIndex}`);
        }
        await pool.query(
          `INSERT INTO habit (id, participant_id, template_id, start_date) VALUES ($1, $2, $3, $4)`,
          [habitId, participantId, templateId, startDate]
        );
        await pool.query(
          `INSERT INTO goal_revision (id, habit_id, effective_from, daily_target, weekday_mask)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            randomUUID(),
            habitId,
            startDate,
            PRIMARY_DAILY_TARGET,
            ALL_WEEKDAYS_MASK,
          ]
        );
        await pool.query(
          `INSERT INTO activity_entry (id, habit_id, activity_date, amount)
           SELECT gen_random_uuid()::text,
                  $1,
                  ($2::date + ((seq - 1) % $3) * interval '1 day')::date,
                  $4
           FROM generate_series(1, $5) AS seq`,
          [
            habitId,
            startDate,
            HISTORY_SEED_DAYS,
            SEED_ENTRY_AMOUNT,
            options.entriesPerHabit,
          ]
        );
      }
    })
  );

  await pool.query("ANALYZE");
  const counts = await pool.query<{
    users: number;
    templates: number;
    habits: number;
    revisions: number;
    entries: number;
  }>(`SELECT
        (SELECT count(*)::int FROM "user") AS users,
        (SELECT count(*)::int FROM activity_template) AS templates,
        (SELECT count(*)::int FROM habit) AS habits,
        (SELECT count(*)::int FROM goal_revision) AS revisions,
        (SELECT count(*)::int FROM activity_entry) AS entries`);

  return {
    accountDate,
    firstTemplateId,
    seedDurationMs: Math.round(performance.now() - seedStart),
    counts: counts.rows[0],
  };
};

const startProductionServer = async (
  port: number,
  databaseURL: string,
  trustedOrigin: string,
  secret: string
) => {
  const startupStart = performance.now();
  const baseURL = `http://127.0.0.1:${port}`;
  const child = spawn(
    "node",
    [
      "node_modules/srvx/bin/srvx.mjs",
      "--prod",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--static",
      "../client",
      "dist/server/server.js",
    ],
    {
      detached: true,
      env: {
        ...process.env,
        NODE_ENV: "production",
        PORT: String(port),
        HOST: "127.0.0.1",
        DATABASE_URL: databaseURL,
        BETTER_AUTH_URL: trustedOrigin,
        BETTER_AUTH_SECRET: secret,
        K_SERVICE: "habitarc-verification",
        NO_COLOR: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  let serverLogs = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    serverLogs += chunk.toString();
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    serverLogs += chunk.toString();
  });
  const stopped = new Promise<void>((resolve) => {
    child.on("close", () => {
      resolve();
    });
  });

  let coldHomeAnonymousMs = 0;
  const deadline = performance.now() + SERVER_READY_TIMEOUT_MS;
  while (performance.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `Production server exited early (${child.exitCode}): ${serverLogs}`
      );
    }
    try {
      const reqStart = performance.now();
      const probe = await fetch(baseURL);
      if (probe.status === 200) {
        await probe.text();
        coldHomeAnonymousMs = performance.now() - reqStart;
        break;
      }
    } catch (error) {
      if (!(error instanceof TypeError)) {
        throw error;
      }
    }
    await sleep(SERVER_POLL_INTERVAL_MS);
  }
  if (coldHomeAnonymousMs === 0) {
    throw new Error(`Production server did not become ready: ${serverLogs}`);
  }
  const serverStartupMs = performance.now() - startupStart;
  return { child, stopped, serverStartupMs, coldHomeAnonymousMs };
};

const measureColdFirstUse = async (
  endpoint: ServerFnEndpoint,
  password: string,
  accountDate: string,
  serverStartupMs: number,
  coldHomeAnonymousMs: number
) => {
  const coldSignIn = await signInAccount(
    endpoint,
    "perf-1@example.test",
    password,
    `198.51.100.${WORKER_IP_OFFSET}`
  );
  const cookieHeader = coldSignIn.setCookieHeaders.join("; ");
  if (
    !cookieHeader.includes("Secure") ||
    !cookieHeader.includes("HttpOnly") ||
    !cookieHeader.toLowerCase().includes("samesite=lax")
  ) {
    throw new Error(
      `Missing expected production cookie flags: ${cookieHeader}`
    );
  }

  const coldHomeStart = performance.now();
  const coldHomeResp = await fetch(endpoint.baseURL, {
    headers: {
      cookie: coldSignIn.cookie,
      "x-forwarded-for": `198.51.100.${WORKER_IP_OFFSET}`,
    },
  });
  const coldHomeText = await coldHomeResp.text();
  const coldHomeAuthenticatedMs = performance.now() - coldHomeStart;
  if (coldHomeResp.status !== 200 || !coldHomeText.includes("Today")) {
    throw new Error(
      `Cold authenticated GET / failed (${coldHomeResp.status}).`
    );
  }

  const coldTracking = await invokeServerFn(endpoint, "getTrackingWorkspace", {
    cookie: coldSignIn.cookie,
    ip: `198.51.100.${WORKER_IP_OFFSET}`,
  });
  if (coldTracking.status !== 200) {
    throw new Error(
      `Cold getTrackingWorkspace failed (${coldTracking.status}).`
    );
  }
  const rawHabits = readAt(coldTracking.body, [
    "result",
    "habitWorkspace",
    "items",
  ]);
  if (!Array.isArray(rawHabits) || rawHabits.length === 0) {
    throw new Error("Expected Habit items for perf-1.");
  }
  const firstHabitId = readStringAt(rawHabits[0], ["id"]);

  const coldHistory = await invokeServerFn(endpoint, "getHistory", {
    cookie: coldSignIn.cookie,
    ip: `198.51.100.${WORKER_IP_OFFSET}`,
    data: { habitId: firstHabitId },
  });
  if (coldHistory.status !== 200) {
    throw new Error(`Cold getHistory failed (${coldHistory.status}).`);
  }

  const coldReport30d = await invokeServerFn(endpoint, "getReport", {
    cookie: coldSignIn.cookie,
    ip: `198.51.100.${WORKER_IP_OFFSET}`,
    data: { habitId: firstHabitId, windowDays: 30 },
  });
  if (coldReport30d.status !== 200) {
    throw new Error(`Cold getReport failed (${coldReport30d.status}).`);
  }

  const coldCreate = await invokeServerFn(endpoint, "createEntry", {
    cookie: coldSignIn.cookie,
    ip: `198.51.100.${WORKER_IP_OFFSET}`,
    data: {
      habitId: firstHabitId,
      activityDate: accountDate,
      amount: SEED_ENTRY_AMOUNT,
      requestKey: randomUUID(),
    },
  });
  if (coldCreate.status !== 200) {
    throw new Error(`Cold createEntry failed (${coldCreate.status}).`);
  }
  const coldEntryId = readStringAt(coldCreate.body, ["result", "entry", "id"]);
  const coldCleanup = await invokeServerFn(endpoint, "deleteEntry", {
    cookie: coldSignIn.cookie,
    ip: `198.51.100.${WORKER_IP_OFFSET}`,
    data: {
      habitId: firstHabitId,
      entryId: coldEntryId,
      expectedVersion: 1,
      requestKey: randomUUID(),
    },
  });
  if (coldCleanup.status !== 200) {
    throw new Error(`Cold cleanup deleteEntry failed (${coldCleanup.status}).`);
  }

  return {
    firstCookie: coldSignIn.cookie,
    firstHabitId,
    metrics: {
      serverStartupToReady: Number(serverStartupMs.toFixed(2)),
      homeAnonymous: Number(coldHomeAnonymousMs.toFixed(2)),
      signInEmail: Number(coldSignIn.elapsedMs.toFixed(2)),
      homeAuthenticated: Number(coldHomeAuthenticatedMs.toFixed(2)),
      getTrackingWorkspace: Number(coldTracking.elapsedMs.toFixed(2)),
      getHistory: Number(coldHistory.elapsedMs.toFixed(2)),
      getReport30d: Number(coldReport30d.elapsedMs.toFixed(2)),
      createEntry: Number(coldCreate.elapsedMs.toFixed(2)),
    },
  };
};

interface ProductionAccessCase {
  label: string;
  fn: ServerFunctionName;
  cookie?: string;
  ip: string;
  data?: unknown;
  omitOrigin?: boolean;
  headers?: Record<string, string>;
  expectedStatus: number;
}

const verifyProductionAccessMatrix = async (
  endpoint: ServerFnEndpoint,
  password: string,
  participantCookie: string,
  habitId: string,
  templateId: string,
  accountDate: string
) => {
  const otherLogin = await signInAccount(
    endpoint,
    "perf-other@example.test",
    password,
    OTHER_PARTICIPANT_IP
  );
  const managerLogin = await signInAccount(
    endpoint,
    "perf-manager@example.test",
    password,
    MANAGER_IP
  );
  const tomorrowDate = addCalendarDays(accountDate, 1);

  const templatePayload = {
    templateId,
    templateVersion: 1,
    name: "Prod Tamper",
    description: "Unauthorized",
    unit: "minutes",
    entryMinimum: 1,
    entryMaximum: 60,
  };
  const goalPayload = {
    habitId,
    expectedVersion: 1,
    effectiveFrom: tomorrowDate,
    dailyTarget: 30,
    weekdays: [1],
    requestKey: randomUUID(),
  };
  const archivePayload = {
    habitId,
    expectedVersion: 1,
    archivedFrom: tomorrowDate,
    requestKey: randomUUID(),
  };
  const reminderPayload = {
    habitId,
    expectedVersion: 1,
    reminderTime: "18:00",
    requestKey: randomUUID(),
  };
  const createEntryPayload = {
    habitId,
    activityDate: accountDate,
    amount: SEED_ENTRY_AMOUNT,
    requestKey: randomUUID(),
  };
  const correctionPayload = {
    habitId,
    entryId: "missing-entry-id",
    expectedVersion: 1,
    activityDate: accountDate,
    amount: SEED_ENTRY_AMOUNT,
    requestKey: randomUUID(),
  };

  const anonIdentity = await invokeServerFn(endpoint, "getIdentity", {
    ip: ANON_IP,
  });
  if (
    anonIdentity.status !== 200 ||
    readAt(anonIdentity.body, ["result"]) !== null
  ) {
    throw new Error("Production anonymous getIdentity must return null (200).");
  }

  const workerIp = `198.51.100.${WORKER_IP_OFFSET}`;
  const habitInput = {
    templateId,
    templateVersion: 1,
    dailyTarget: 30,
    weekdays: [1],
  };
  const anonSpecs: readonly [ServerFunctionName, unknown?][] = [
    ["getWorkspace", "participant"],
    ["listTemplates"],
    ["createTemplate", templatePayload],
    ["updateTemplate", templatePayload],
    ["archiveTemplate", { templateId, templateVersion: 1 }],
    ["listHabits"],
    ["createHabit", habitInput],
    ["reviseGoal", goalPayload],
    ["archiveHabit", archivePayload],
    ["setReminder", reminderPayload],
    ["getToday"],
    ["getTrackingWorkspace"],
    ["getHistory", { habitId }],
    ["getReport", { habitId, windowDays: 7 }],
    ["createEntry", createEntryPayload],
    ["updateEntry", correctionPayload],
    ["deleteEntry", correctionPayload],
  ];
  const participantDeniedSpecs: readonly [ServerFunctionName, unknown][] = [
    ["getWorkspace", "program-manager"],
    ["createTemplate", templatePayload],
    ["updateTemplate", templatePayload],
    ["archiveTemplate", { templateId, templateVersion: 1 }],
  ];
  const managerDeniedSpecs: readonly [ServerFunctionName, unknown?][] = [
    ["getWorkspace", "participant"],
    ["listHabits"],
    ["createHabit", habitInput],
    ["reviseGoal", goalPayload],
    ["archiveHabit", archivePayload],
    ["setReminder", reminderPayload],
    ["getToday"],
    ["getTrackingWorkspace"],
    ["getHistory", { habitId }],
    ["getReport", { habitId, windowDays: 7 }],
    ["createEntry", createEntryPayload],
    ["updateEntry", correctionPayload],
    ["deleteEntry", correctionPayload],
  ];
  const crossSpecs: readonly [ServerFunctionName, unknown][] = [
    ["getHistory", { habitId }],
    ["getReport", { habitId, windowDays: 7 }],
    ["createEntry", createEntryPayload],
    ["reviseGoal", goalPayload],
    ["archiveHabit", archivePayload],
    ["setReminder", reminderPayload],
    ["updateEntry", correctionPayload],
    ["deleteEntry", correctionPayload],
  ];

  const cases: ProductionAccessCase[] = [
    ...anonSpecs.map(([fn, data]) => ({
      label: `anon ${fn}`,
      fn,
      data,
      ip: ANON_IP,
      expectedStatus: 401,
    })),
    ...participantDeniedSpecs.map(([fn, data]) => ({
      label: `participant ${fn}`,
      fn,
      cookie: participantCookie,
      data,
      ip: workerIp,
      expectedStatus: 403,
    })),
    ...managerDeniedSpecs.map(([fn, data]) => ({
      label: `manager ${fn}`,
      fn,
      cookie: managerLogin.cookie,
      data,
      ip: MANAGER_IP,
      expectedStatus: 403,
    })),
    ...crossSpecs.map(([fn, data]) => ({
      label: `cross ${fn}`,
      fn,
      cookie: otherLogin.cookie,
      data,
      ip: OTHER_PARTICIPANT_IP,
      expectedStatus: 404,
    })),
    {
      label: "evil-origin createEntry",
      fn: "createEntry",
      cookie: participantCookie,
      data: createEntryPayload,
      ip: workerIp,
      headers: { origin: "https://evil.example" },
      expectedStatus: 403,
    },
    {
      label: "missing-origin createEntry",
      fn: "createEntry",
      cookie: participantCookie,
      data: createEntryPayload,
      ip: workerIp,
      omitOrigin: true,
      expectedStatus: 403,
    },
    {
      label: "cross-site createEntry",
      fn: "createEntry",
      cookie: participantCookie,
      data: createEntryPayload,
      ip: workerIp,
      headers: { "sec-fetch-site": "cross-site" },
      expectedStatus: 403,
    },
  ];

  const results = await Promise.all(
    cases.map(async (item) => ({
      item,
      response: await invokeServerFn(endpoint, item.fn, {
        cookie: item.cookie,
        ip: item.ip,
        data: item.data,
        omitOrigin: item.omitOrigin,
        headers: item.headers,
      }),
    }))
  );
  for (const { item, response } of results) {
    if (response.status !== item.expectedStatus) {
      throw new Error(
        `Production access check "${item.label}" expected ${item.expectedStatus}, got ${response.status}`
      );
    }
    if (response.headers.get("cache-control")?.includes("no-store") !== true) {
      throw new Error(
        `Production access check "${item.label}" missing no-store Cache-Control.`
      );
    }
    if (response.headers.get("x-content-type-options") !== "nosniff") {
      throw new Error(
        `Production access check "${item.label}" missing nosniff header.`
      );
    }
  }

  const routeChecks = await Promise.all([
    fetch(`${endpoint.baseURL}/habits/${habitId}/history`),
    fetch(`${endpoint.baseURL}/reports?habitId=${habitId}`),
    fetch(`${endpoint.baseURL}/reports?habitId=${habitId}`, {
      headers: { cookie: managerLogin.cookie },
    }),
    fetch(`${endpoint.baseURL}/reports?habitId=${habitId}`, {
      headers: { cookie: otherLogin.cookie },
    }),
  ]);
  const expectedRouteStatuses = [401, 401, 403, 404];
  for (const [index, expected] of expectedRouteStatuses.entries()) {
    const actual = routeChecks[index]?.status;
    if (actual !== expected) {
      throw new Error(
        `Production SSR access check #${index + 1} expected ${expected}, got ${actual}`
      );
    }
  }

  const disabledSignup = await fetch(
    `${endpoint.baseURL}/api/auth/sign-up/email`,
    {
      method: "POST",
      headers: {
        origin: endpoint.trustedOrigin,
        "content-type": "application/json",
        "x-forwarded-for": DISABLED_AUTH_IP,
      },
      body: "{}",
    }
  );
  if (disabledSignup.status !== 404) {
    throw new Error(
      `Expected disabled signup 404, got ${disabledSignup.status}`
    );
  }

  const revokeResp = await fetch(`${endpoint.baseURL}/api/auth/sign-out`, {
    method: "POST",
    headers: {
      cookie: otherLogin.cookie,
      origin: endpoint.trustedOrigin,
      "content-type": "application/json",
      "x-forwarded-for": OTHER_PARTICIPANT_IP,
    },
    body: "{}",
  });
  if (revokeResp.status !== 200) {
    throw new Error(`Sign out failed (${revokeResp.status})`);
  }
  const afterRevoke = await invokeServerFn(endpoint, "getTrackingWorkspace", {
    cookie: otherLogin.cookie,
    ip: OTHER_PARTICIPANT_IP,
  });
  if (afterRevoke.status !== 401) {
    throw new Error(`Expected 401 after sign out, got ${afterRevoke.status}`);
  }

  const badLoginBody = JSON.stringify({
    email: "perf-other@example.test",
    password: "wrong-password-for-throttle",
  });
  for (const attempt of Array.from({ length: SIGN_IN_THROTTLE_LIMIT }).keys()) {
    const attemptResp = await fetch(
      `${endpoint.baseURL}/api/auth/sign-in/email`,
      {
        method: "POST",
        headers: {
          origin: endpoint.trustedOrigin,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          "x-forwarded-for": THROTTLE_IP,
        },
        body: badLoginBody,
      }
    );
    if (attemptResp.status !== 401) {
      throw new Error(
        `Expected 401 on throttled pre-limit attempt ${attempt + 1}, got ${attemptResp.status}`
      );
    }
  }
  const throttledResp = await fetch(
    `${endpoint.baseURL}/api/auth/sign-in/email`,
    {
      method: "POST",
      headers: {
        origin: endpoint.trustedOrigin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        "x-forwarded-for": THROTTLE_IP,
      },
      body: badLoginBody,
    }
  );
  if (throttledResp.status !== 429) {
    throw new Error(
      `Expected 429 on 11th sign-in attempt, got ${throttledResp.status}`
    );
  }
  return cases.length + routeChecks.length + 4;
};

const executeReadStep = async (
  ctx: StepContext,
  habitId: string,
  opSlot: number
) => {
  const readSpecs: Record<
    number,
    { label: string; fn: ServerFunctionName; data?: unknown }
  > = {
    0: { label: "getTrackingWorkspace", fn: "getTrackingWorkspace" },
    1: { label: "getToday", fn: "getToday" },
    2: { label: "listHabits", fn: "listHabits" },
    3: { label: "listTemplates", fn: "listTemplates" },
    4: { label: "getHistory", fn: "getHistory", data: { habitId } },
    5: {
      label: "getReport_7d",
      fn: "getReport",
      data: { habitId, windowDays: 7 },
    },
    6: {
      label: "getReport_30d",
      fn: "getReport",
      data: { habitId, windowDays: 30 },
    },
  };
  const spec = readSpecs[opSlot] ?? readSpecs[READ_SLOTS_COUNT - 1];
  if (spec === undefined) {
    throw new Error("Expected read operation spec.");
  }
  const response = await invokeServerFn(ctx.endpoint, spec.fn, {
    cookie: ctx.worker.cookie,
    ip: ctx.worker.ip,
    data: spec.data,
  });
  if (response.status === 200) {
    if (ctx.recordMetrics) {
      ctx.collector.record("read", spec.label, response.elapsedMs);
    }
    return;
  }
  ctx.collector.recordError(
    `${ctx.worker.email} ${spec.label} returned ${response.status}`
  );
};

const toggleHabitReminder = async (ctx: StepContext, habit: SeededHabit) => {
  const response = await invokeServerFn(ctx.endpoint, "setReminder", {
    cookie: ctx.worker.cookie,
    ip: ctx.worker.ip,
    data: {
      habitId: habit.id,
      expectedVersion: habit.version,
      reminderTime: habit.reminderOn ? null : "18:00",
      requestKey: randomUUID(),
    },
  });
  if (response.status === 200) {
    habit.version += 1;
    habit.reminderOn = !habit.reminderOn;
    if (ctx.recordMetrics) {
      ctx.collector.record("write", "setReminder", response.elapsedMs);
    }
    return;
  }
  ctx.collector.recordError(
    `${ctx.worker.email} setReminder returned ${response.status}`
  );
};

const createActiveEntry = async (
  ctx: StepContext,
  habit: SeededHabit
): Promise<ActiveEntry | null> => {
  const response = await invokeServerFn(ctx.endpoint, "createEntry", {
    cookie: ctx.worker.cookie,
    ip: ctx.worker.ip,
    data: {
      habitId: habit.id,
      activityDate: ctx.worker.accountDate,
      amount: SEED_ENTRY_AMOUNT,
      requestKey: randomUUID(),
    },
  });
  if (response.status === 200) {
    const kind = readStringAt(response.body, ["result", "kind"]);
    if (kind !== "created") {
      ctx.collector.recordError(
        `${ctx.worker.email} createEntry unexpected kind: ${kind}`
      );
    }
    if (ctx.recordMetrics) {
      ctx.collector.record("write", "createEntry", response.elapsedMs);
    }
    return {
      habitId: habit.id,
      entryId: readStringAt(response.body, ["result", "entry", "id"]),
      version: 1,
    };
  }
  ctx.collector.recordError(
    `${ctx.worker.email} createEntry returned ${response.status}`
  );
  return null;
};

const updateActiveEntry = async (
  ctx: StepContext,
  activeEntry: ActiveEntry
): Promise<ActiveEntry> => {
  const response = await invokeServerFn(ctx.endpoint, "updateEntry", {
    cookie: ctx.worker.cookie,
    ip: ctx.worker.ip,
    data: {
      habitId: activeEntry.habitId,
      entryId: activeEntry.entryId,
      expectedVersion: activeEntry.version,
      activityDate: ctx.worker.accountDate,
      amount: SEED_ENTRY_AMOUNT + 1,
      requestKey: randomUUID(),
    },
  });
  if (response.status === 200) {
    const kind = readStringAt(response.body, ["result", "kind"]);
    if (kind !== "applied") {
      ctx.collector.recordError(
        `${ctx.worker.email} updateEntry unexpected kind: ${kind}`
      );
    }
    if (ctx.recordMetrics) {
      ctx.collector.record("write", "updateEntry", response.elapsedMs);
    }
    return { ...activeEntry, version: 2 };
  }
  ctx.collector.recordError(
    `${ctx.worker.email} updateEntry returned ${response.status}`
  );
  return activeEntry;
};

const deleteActiveEntry = async (
  ctx: StepContext,
  activeEntry: ActiveEntry
): Promise<{ nextEntry: ActiveEntry | null; advanceHabit: boolean }> => {
  const response = await invokeServerFn(ctx.endpoint, "deleteEntry", {
    cookie: ctx.worker.cookie,
    ip: ctx.worker.ip,
    data: {
      habitId: activeEntry.habitId,
      entryId: activeEntry.entryId,
      expectedVersion: activeEntry.version,
      requestKey: randomUUID(),
    },
  });
  if (response.status === 200) {
    const kind = readStringAt(response.body, ["result", "kind"]);
    if (kind !== "applied") {
      ctx.collector.recordError(
        `${ctx.worker.email} deleteEntry unexpected kind: ${kind}`
      );
    }
    if (ctx.recordMetrics) {
      ctx.collector.record("write", "deleteEntry", response.elapsedMs);
    }
    return { nextEntry: null, advanceHabit: true };
  }
  ctx.collector.recordError(
    `${ctx.worker.email} deleteEntry returned ${response.status}`
  );
  return { nextEntry: activeEntry, advanceHabit: false };
};

const executeWriteStep = async (
  ctx: StepContext,
  habit: SeededHabit,
  activeEntry: ActiveEntry | null
): Promise<{ nextEntry: ActiveEntry | null; advanceHabit: boolean }> => {
  if (activeEntry === null) {
    return {
      nextEntry: await createActiveEntry(ctx, habit),
      advanceHabit: false,
    };
  }
  if (activeEntry.version === 1) {
    return {
      nextEntry: await updateActiveEntry(ctx, activeEntry),
      advanceHabit: false,
    };
  }
  return await deleteActiveEntry(ctx, activeEntry);
};

const runWorkerPhase = async (
  endpoint: ServerFnEndpoint,
  workers: readonly WorkerContext[],
  durationSeconds: number,
  thinkMs: number,
  recordMetrics: boolean,
  collector: MetricCollector
) => {
  if (durationSeconds <= 0 || workers.length === 0) {
    return;
  }
  const phaseEnd = performance.now() + durationSeconds * 1000;

  await Promise.all(
    workers.map(async (worker, workerIndex) => {
      const ctx: StepContext = {
        endpoint,
        worker,
        recordMetrics,
        collector,
      };
      let step = workerIndex;
      let habitCursor = 0;
      let activeEntry: ActiveEntry | null = null;

      while (performance.now() < phaseEnd) {
        const opSlot = step % SLOTS_PER_CYCLE;
        const currentHabit = worker.habits[habitCursor % worker.habits.length];
        if (currentHabit === undefined) {
          throw new Error("Missing worker habit.");
        }
        try {
          if (opSlot < READ_SLOTS_COUNT) {
            await executeReadStep(ctx, currentHabit.id, opSlot);
          } else {
            const writeResult = await executeWriteStep(
              ctx,
              currentHabit,
              activeEntry
            );
            activeEntry = writeResult.nextEntry;
            if (writeResult.advanceHabit) {
              habitCursor += 1;
              if (habitCursor % REMINDER_EVERY_HABIT_CYCLES === 0) {
                await toggleHabitReminder(ctx, currentHabit);
              }
            }
          }
        } catch (error) {
          collector.recordError(
            `${worker.email} threw: ${error instanceof Error ? error.message : String(error)}`
          );
        }
        step += 1;
        await sleep(thinkMs);
      }

      if (activeEntry !== null) {
        await invokeServerFn(endpoint, "deleteEntry", {
          cookie: worker.cookie,
          ip: worker.ip,
          data: {
            habitId: activeEntry.habitId,
            entryId: activeEntry.entryId,
            expectedVersion: activeEntry.version,
            requestKey: randomUUID(),
          },
        });
      }
    })
  );
};

const authenticateWorkers = async (
  endpoint: ServerFnEndpoint,
  options: Options,
  password: string,
  accountDate: string,
  firstCookie: string
): Promise<WorkerContext[]> => {
  const workers: WorkerContext[] = [];
  for (let userIndex = 0; userIndex < options.users; userIndex += 1) {
    const email = `perf-${userIndex + 1}@example.test`;
    const ip = `198.51.100.${WORKER_IP_OFFSET + userIndex}`;
    let cookie = firstCookie;
    if (userIndex > 0) {
      ({ cookie } = await signInAccount(endpoint, email, password, ip));
    }
    const habitsResp = await invokeServerFn(endpoint, "listHabits", {
      cookie,
      ip,
    });
    if (habitsResp.status !== 200) {
      throw new Error(`listHabits failed for ${email}`);
    }
    const items = readAt(habitsResp.body, ["result", "items"]);
    if (!Array.isArray(items) || items.length !== options.habitsPerUser) {
      throw new Error(`Expected ${options.habitsPerUser} habits for ${email}`);
    }
    workers.push({
      email,
      ip,
      cookie,
      accountDate,
      habits: items.map((item) => ({
        id: readStringAt(item, ["id"]),
        version: Number(readAt(item, ["version"])),
        reminderOn: false,
      })),
    });
  }
  return workers;
};

const run = async () => {
  const databaseURL = process.env.TEST_DATABASE_URL;
  if (databaseURL === undefined || databaseURL.length === 0) {
    throw new Error(
      "TEST_DATABASE_URL must point to a disposable PostgreSQL database."
    );
  }
  if (!existsSync("dist/server/server.js")) {
    throw new Error(
      "Production build missing (dist/server/server.js). Run `vp run build` first."
    );
  }

  const options = parseCliOptions();
  const serverFnIds = await loadProductionServerFunctionIds();
  const databaseName = `perf_${randomUUID().replaceAll("-", "")}`;
  const isolatedURL = new URL(databaseURL);
  isolatedURL.pathname = `/${databaseName}`;

  const control = new Pool({ connectionString: databaseURL });
  const pool = new Pool({
    connectionString: isolatedURL.toString(),
    max: Math.max(12, options.users + 2),
  });

  const secret = randomBytes(48).toString("base64");
  const password = randomBytes(24).toString("base64url");
  const trustedOrigin = "https://habitarc.example";
  const port = await allocatePort();
  const endpoint: ServerFnEndpoint = {
    baseURL: `http://127.0.0.1:${port}`,
    trustedOrigin,
    ids: serverFnIds,
  };
  let databaseCreated = false;
  let child: ChildProcess | undefined;
  let stopped: Promise<void> | undefined;

  try {
    await control.query(`CREATE DATABASE "${databaseName}"`);
    databaseCreated = true;
    await migrate(pool);

    const seeded = await seedWorkload(
      pool,
      options,
      trustedOrigin,
      secret,
      password
    );
    const server = await startProductionServer(
      port,
      isolatedURL.toString(),
      trustedOrigin,
      secret
    );
    ({ child, stopped } = server);

    const cold = await measureColdFirstUse(
      endpoint,
      password,
      seeded.accountDate,
      server.serverStartupMs,
      server.coldHomeAnonymousMs
    );

    const accessChecksCount = await verifyProductionAccessMatrix(
      endpoint,
      password,
      cold.firstCookie,
      cold.firstHabitId,
      seeded.firstTemplateId,
      seeded.accountDate
    );

    const workers = await authenticateWorkers(
      endpoint,
      options,
      password,
      seeded.accountDate,
      cold.firstCookie
    );

    const readSamples: number[] = [];
    const writeSamples: number[] = [];
    const perOperation = new Map<string, number[]>();
    const unexpectedErrors: string[] = [];
    const collector: MetricCollector = {
      record: (kind, operation, elapsedMs) => {
        if (kind === "read") {
          readSamples.push(elapsedMs);
        } else {
          writeSamples.push(elapsedMs);
        }
        const existing = perOperation.get(operation) ?? [];
        existing.push(elapsedMs);
        perOperation.set(operation, existing);
      },
      recordError: (message) => {
        unexpectedErrors.push(message);
      },
    };

    await runWorkerPhase(
      endpoint,
      workers,
      options.warmupSeconds,
      options.thinkMs,
      false,
      collector
    );
    await runWorkerPhase(
      endpoint,
      workers,
      options.durationSeconds,
      options.thinkMs,
      true,
      collector
    );

    const readsSummary = roundSummary(summarizeLatencies(readSamples));
    const writesSummary = roundSummary(summarizeLatencies(writeSamples));
    const byOperation: Record<string, LatencySummary> = {};
    for (const [operation, samples] of perOperation.entries()) {
      byOperation[operation] = roundSummary(summarizeLatencies(samples));
    }

    const report = {
      workload: {
        users: options.users,
        habitsPerUser: options.habitsPerUser,
        entriesPerHabit: options.entriesPerHabit,
        warmupSeconds: options.warmupSeconds,
        durationSeconds: options.durationSeconds,
        thinkMs: options.thinkMs,
      },
      database: {
        seedDurationMs: seeded.seedDurationMs,
        counts: seeded.counts,
      },
      coldFirstUseMs: cold.metrics,
      productionAccessMatrixChecks: accessChecksCount,
      productionAccessMatrixStatus: "PASS",
      warm: {
        totalRequests: readsSummary.count + writesSummary.count,
        unexpectedErrorCount: unexpectedErrors.length,
        unexpectedErrors: unexpectedErrors.slice(0, 20),
        reads: readsSummary,
        writes: writesSummary,
        byOperation,
      },
      targets: {
        readP95TargetMs: TARGET_RESPONSE_P95_MS,
        writeP95TargetMs: TARGET_RESPONSE_P95_MS,
        readP95Pass:
          readsSummary.count > 0 && readsSummary.p95 <= TARGET_RESPONSE_P95_MS,
        writeP95Pass:
          writesSummary.count > 0 &&
          writesSummary.p95 <= TARGET_RESPONSE_P95_MS,
        zeroUnexpectedErrors: unexpectedErrors.length === 0,
      },
    };

    const output = `${JSON.stringify(report, null, 2)}\n`;
    if (options.outputPath !== undefined) {
      await writeFile(options.outputPath, output, "utf-8");
    }
    process.stdout.write(output);

    if (
      !report.targets.readP95Pass ||
      !report.targets.writeP95Pass ||
      !report.targets.zeroUnexpectedErrors
    ) {
      process.exitCode = 1;
    }
  } finally {
    await stopChildProcessGroup(child, stopped);
    await pool.end();
    if (databaseCreated) {
      await control.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
    }
    await control.end();
  }
};

await run();
