/* eslint-disable no-await-in-loop, promise/avoid-new -- Sequential benchmark requests per virtual user and process/socket bridging. */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import nodePath from "node:path";
import { parseArgs } from "node:util";

import { defaultSerovalDeserializerPlugins } from "@tanstack/react-router/ssr/server";
import { Pool } from "pg";
import { fromCrossJSON, toJSONAsync } from "seroval";
import type { SerovalNode } from "seroval";

import { addCalendarDays } from "../src/calendar";
import { createDatabase } from "../src/server/database";
import { migrate } from "../src/server/migrate";
import { provisionAccounts } from "../src/server/provision";
import { summarizeLatencies } from "./performance-metrics";
import type { LatencySummary } from "./performance-metrics";

const SERVER_FUNCTIONS = [
  "getIdentity",
  "getWorkspace",
  "listTemplates",
  "createTemplate",
  "updateTemplate",
  "archiveTemplate",
  "listHabits",
  "createHabit",
  "reviseGoal",
  "archiveHabit",
  "setReminder",
  "getToday",
  "getTrackingWorkspace",
  "getHistory",
  "getReport",
  "createEntry",
  "updateEntry",
  "deleteEntry",
] as const;

type ServerFunctionName = (typeof SERVER_FUNCTIONS)[number];

const SERVER_FUNCTION_METHODS: Record<ServerFunctionName, "GET" | "POST"> = {
  getIdentity: "GET",
  getWorkspace: "GET",
  listTemplates: "GET",
  createTemplate: "POST",
  updateTemplate: "POST",
  archiveTemplate: "POST",
  listHabits: "GET",
  createHabit: "POST",
  reviseGoal: "POST",
  archiveHabit: "POST",
  setReminder: "POST",
  getToday: "GET",
  getTrackingWorkspace: "GET",
  getHistory: "GET",
  getReport: "GET",
  createEntry: "POST",
  updateEntry: "POST",
  deleteEntry: "POST",
};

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
  targetToggle: boolean;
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

interface ServerEnvironment {
  baseURL: string;
  trustedOrigin: string;
  serverFnIds: ReadonlyMap<ServerFunctionName, string>;
}

interface MetricCollector {
  record: (
    kind: "read" | "write",
    operation: string,
    elapsedMs: number
  ) => void;
  recordError: (message: string) => void;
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
      300,
      "duration-seconds"
    ),
    entriesPerHabit: parseWholePositiveArg(
      values["entries-per-habit"],
      10_000,
      "entries-per-habit"
    ),
    habitsPerUser: parseWholePositiveArg(
      values["habits-per-user"],
      10,
      "habits-per-user"
    ),
    users: parseWholePositiveArg(values.users, 10, "users"),
    warmupSeconds: parseWholePositiveArg(
      values["warmup-seconds"],
      5,
      "warmup-seconds",
      true
    ),
    thinkMs: parseWholePositiveArg(values["think-ms"], 50, "think-ms", true),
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

const allocatePort = async (): Promise<number> =>
  await new Promise((resolve, reject) => {
    const listener = createServer();
    listener.on("error", reject);
    listener.listen(0, "127.0.0.1", () => {
      const address = listener.address();
      if (address === null || typeof address === "string") {
        listener.close();
        reject(new Error("Could not allocate test port."));
        return;
      }
      listener.close(() => {
        resolve(address.port);
      });
    });
  });

const collectServerFiles = async (directory: string): Promise<string[]> => {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const fullPath = nodePath.join(directory, entry.name);
      if (entry.isDirectory()) {
        return await collectServerFiles(fullPath);
      }
      return entry.name.endsWith(".js") ? [fullPath] : [];
    })
  );
  return nested.flat();
};

const loadProductionServerFunctionIds = async (): Promise<
  Map<ServerFunctionName, string>
> => {
  const files = await collectServerFiles("dist/server");
  const ids = new Map<ServerFunctionName, string>();
  const rpcPattern =
    /createServerRpc\(\{\s*id:\s*"(?<id>[^"]+)",\s*name:\s*"(?<name>[^"]+)",\s*filename:\s*"src\/server\/functions\.ts"\s*\}/gu;
  for (const file of files) {
    const contents = await readFile(file, "utf-8");
    for (const match of contents.matchAll(rpcPattern)) {
      const name = match.groups?.name;
      const id = match.groups?.id;
      if (
        name !== undefined &&
        id !== undefined &&
        (SERVER_FUNCTIONS as readonly string[]).includes(name)
      ) {
        // eslint-disable-next-line typescript/no-unsafe-type-assertion -- Guarded by SERVER_FUNCTIONS membership check.
        ids.set(name as ServerFunctionName, id);
      }
    }
  }
  for (const expected of SERVER_FUNCTIONS) {
    if (!ids.has(expected)) {
      throw new Error(
        `Missing production server function ID for ${expected} in dist/server.`
      );
    }
  }
  return ids;
};

const cookieFrom = (response: Response): string =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");

const readAt = (root: unknown, path: readonly string[]): unknown => {
  let current: unknown = root;
  for (const segment of path) {
    if (typeof current !== "object" || current === null) {
      throw new TypeError(`Expected object while reading ${path.join(".")}`);
    }
    current = Object.getOwnPropertyDescriptor(current, segment)?.value;
  }
  return current;
};

const readStringAt = (root: unknown, path: readonly string[]): string => {
  const value = readAt(root, path);
  if (typeof value !== "string") {
    throw new TypeError(`Expected string at ${path.join(".")}`);
  }
  return value;
};

const sleep = async (ms: number): Promise<void> => {
  if (ms <= 0) {
    return;
  }
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
};

const invokeServerFn = async (
  env: ServerEnvironment,
  name: ServerFunctionName,
  options: {
    cookie?: string;
    ip?: string;
    origin?: string;
    data?: unknown;
  } = {}
) => {
  const id = env.serverFnIds.get(name);
  if (id === undefined) {
    throw new Error(`Unknown server function: ${name}`);
  }
  const method = SERVER_FUNCTION_METHODS[name];
  const url = new URL(`/_serverFn/${id}`, env.baseURL);
  const headers: Record<string, string> = {
    "x-tsr-serverFn": "true",
    accept: "application/json",
    "sec-fetch-site": "same-origin",
  };
  if (options.cookie !== undefined && options.cookie.length > 0) {
    headers.cookie = options.cookie;
  }
  if (options.ip !== undefined) {
    headers["x-forwarded-for"] = options.ip;
  }
  let body: string | undefined;
  if (method === "GET") {
    if (options.data !== undefined) {
      url.searchParams.set(
        "payload",
        JSON.stringify(await toJSONAsync({ data: options.data }))
      );
    }
  } else {
    headers["content-type"] = "application/json";
    headers.origin = options.origin ?? env.trustedOrigin;
    body = JSON.stringify(
      await toJSONAsync(
        options.data === undefined ? {} : { data: options.data }
      )
    );
  }

  const start = performance.now();
  const response = await fetch(url, { method, headers, body });
  const text = await response.text();
  const elapsedMs = performance.now() - start;
  let parsed: unknown = text;
  try {
    const serialized: unknown = JSON.parse(text);
    // eslint-disable-next-line typescript/no-unsafe-type-assertion -- Compiled server functions return Seroval payloads.
    parsed = fromCrossJSON(serialized as SerovalNode, {
      refs: new Map(),
      plugins: defaultSerovalDeserializerPlugins,
    });
  } catch {
    // Plain-text error payloads remain strings.
  }
  return { status: response.status, body: parsed, elapsedMs };
};

const signInAccount = async (
  env: ServerEnvironment,
  email: string,
  password: string,
  ip: string
) => {
  const start = performance.now();
  const response = await fetch(`${env.baseURL}/api/auth/sign-in/email`, {
    method: "POST",
    headers: {
      origin: env.trustedOrigin,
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
  const historyDays = 500;
  const startDate = addCalendarDays(accountDate, -historyDays);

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
        unit === "minutes" ? 60 : 500,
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
  if (otherId === undefined || templateIds[0] === undefined) {
    throw new Error("Expected seeded accounts and templates.");
  }
  const otherHabitId = randomUUID();
  await pool.query(
    `INSERT INTO habit (id, participant_id, template_id, start_date) VALUES ($1, $2, $3, $4)`,
    [otherHabitId, otherId, templateIds[0], startDate]
  );
  await pool.query(
    `INSERT INTO goal_revision (id, habit_id, effective_from, daily_target, weekday_mask) VALUES ($1, $2, $3, 60, 127)`,
    [randomUUID(), otherHabitId, startDate]
  );
  await pool.query(
    `INSERT INTO activity_entry (id, habit_id, activity_date, amount) VALUES ($1, $2, $3, 10)`,
    [randomUUID(), otherHabitId, addCalendarDays(accountDate, -1)]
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
           VALUES ($1, $2, $3, 60, 127)`,
          [randomUUID(), habitId, startDate]
        );
        await pool.query(
          `INSERT INTO activity_entry (id, habit_id, activity_date, amount)
           SELECT gen_random_uuid()::text,
                  $1,
                  ($2::date + ((seq - 1) % $3) * interval '1 day')::date,
                  5
           FROM generate_series(1, $4) AS seq`,
          [habitId, startDate, historyDays, options.entriesPerHabit]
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
  const deadline = performance.now() + 25_000;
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
    } catch {
      // Server still binding listener.
    }
    await sleep(50);
  }
  if (coldHomeAnonymousMs === 0) {
    throw new Error(`Production server did not become ready: ${serverLogs}`);
  }
  const serverStartupMs = performance.now() - startupStart;
  return { child, stopped, serverStartupMs, coldHomeAnonymousMs };
};

const stopProductionServer = async (
  child: ChildProcess | undefined,
  stopped: Promise<void> | undefined
) => {
  if (child?.pid === undefined) {
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
  if (stopped !== undefined) {
    await stopped;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // Process group already stopped.
  }
};

const measureColdFirstUse = async (
  env: ServerEnvironment,
  password: string,
  accountDate: string,
  serverStartupMs: number,
  coldHomeAnonymousMs: number
) => {
  const coldSignIn = await signInAccount(
    env,
    "perf-1@example.test",
    password,
    "198.51.100.11"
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
  const coldHomeResp = await fetch(env.baseURL, {
    headers: { cookie: coldSignIn.cookie, "x-forwarded-for": "198.51.100.11" },
  });
  const coldHomeText = await coldHomeResp.text();
  const coldHomeAuthenticatedMs = performance.now() - coldHomeStart;
  if (coldHomeResp.status !== 200 || !coldHomeText.includes("Today")) {
    throw new Error(
      `Cold authenticated GET / failed (${coldHomeResp.status}).`
    );
  }

  const coldTracking = await invokeServerFn(env, "getTrackingWorkspace", {
    cookie: coldSignIn.cookie,
    ip: "198.51.100.11",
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

  const coldHistory = await invokeServerFn(env, "getHistory", {
    cookie: coldSignIn.cookie,
    ip: "198.51.100.11",
    data: { habitId: firstHabitId },
  });
  if (coldHistory.status !== 200) {
    throw new Error(`Cold getHistory failed (${coldHistory.status}).`);
  }

  const coldReport30d = await invokeServerFn(env, "getReport", {
    cookie: coldSignIn.cookie,
    ip: "198.51.100.11",
    data: { habitId: firstHabitId, windowDays: 30 },
  });
  if (coldReport30d.status !== 200) {
    throw new Error(`Cold getReport failed (${coldReport30d.status}).`);
  }

  const coldCreate = await invokeServerFn(env, "createEntry", {
    cookie: coldSignIn.cookie,
    ip: "198.51.100.11",
    data: {
      habitId: firstHabitId,
      activityDate: accountDate,
      amount: 5,
      requestKey: randomUUID(),
    },
  });
  if (coldCreate.status !== 200) {
    throw new Error(`Cold createEntry failed (${coldCreate.status}).`);
  }
  const coldEntryId = readStringAt(coldCreate.body, ["result", "entry", "id"]);
  const coldCleanup = await invokeServerFn(env, "deleteEntry", {
    cookie: coldSignIn.cookie,
    ip: "198.51.100.11",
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

const verifyProductionAccessSpotCheck = async (
  env: ServerEnvironment,
  password: string,
  participantCookie: string,
  habitId: string,
  accountDate: string
) => {
  const otherLogin = await signInAccount(
    env,
    "perf-other@example.test",
    password,
    "198.51.100.51"
  );
  const managerLogin = await signInAccount(
    env,
    "perf-manager@example.test",
    password,
    "198.51.100.52"
  );
  const accessChecks = await Promise.all([
    invokeServerFn(env, "getTrackingWorkspace", { ip: "198.51.100.50" }),
    invokeServerFn(env, "createTemplate", {
      cookie: participantCookie,
      ip: "198.51.100.11",
      data: {
        name: "Forbidden",
        description: "",
        unit: "minutes",
        entryMinimum: 1,
        entryMaximum: 10,
      },
    }),
    invokeServerFn(env, "getToday", {
      cookie: managerLogin.cookie,
      ip: "198.51.100.52",
    }),
    invokeServerFn(env, "getReport", {
      cookie: otherLogin.cookie,
      ip: "198.51.100.51",
      data: { habitId, windowDays: 7 },
    }),
    invokeServerFn(env, "createEntry", {
      cookie: otherLogin.cookie,
      ip: "198.51.100.51",
      data: {
        habitId,
        activityDate: accountDate,
        amount: 5,
        requestKey: randomUUID(),
      },
    }),
    invokeServerFn(env, "createEntry", {
      cookie: participantCookie,
      ip: "198.51.100.11",
      origin: "https://evil.example",
      data: {
        habitId,
        activityDate: accountDate,
        amount: 5,
        requestKey: randomUUID(),
      },
    }),
  ]);
  const expectedStatuses = [401, 403, 403, 404, 404, 403];
  for (let idx = 0; idx < expectedStatuses.length; idx += 1) {
    if (accessChecks[idx]?.status !== expectedStatuses[idx]) {
      throw new Error(
        `Production access check #${idx + 1} expected ${expectedStatuses[idx]}, got ${accessChecks[idx]?.status}`
      );
    }
  }
  const disabledSignup = await fetch(`${env.baseURL}/api/auth/sign-up/email`, {
    method: "POST",
    headers: {
      origin: env.trustedOrigin,
      "content-type": "application/json",
      "x-forwarded-for": "198.51.100.53",
    },
    body: "{}",
  });
  if (disabledSignup.status !== 404) {
    throw new Error(
      `Expected disabled signup 404, got ${disabledSignup.status}`
    );
  }
  const revokeResp = await fetch(`${env.baseURL}/api/auth/sign-out`, {
    method: "POST",
    headers: {
      cookie: otherLogin.cookie,
      origin: env.trustedOrigin,
      "content-type": "application/json",
      "x-forwarded-for": "198.51.100.51",
    },
    body: "{}",
  });
  if (revokeResp.status !== 200) {
    throw new Error(`Sign out failed (${revokeResp.status})`);
  }
  const afterRevoke = await invokeServerFn(env, "getTrackingWorkspace", {
    cookie: otherLogin.cookie,
    ip: "198.51.100.51",
  });
  if (afterRevoke.status !== 401) {
    throw new Error(`Expected 401 after sign out, got ${afterRevoke.status}`);
  }
};

const executeReadStep = async (
  env: ServerEnvironment,
  worker: WorkerContext,
  habitId: string,
  opSlot: number,
  record: boolean,
  collector: MetricCollector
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
  const spec = readSpecs[opSlot] ?? readSpecs[6];
  if (spec === undefined) {
    throw new Error("Expected read operation spec.");
  }
  const response = await invokeServerFn(env, spec.fn, {
    cookie: worker.cookie,
    ip: worker.ip,
    data: spec.data,
  });
  if (response.status === 200) {
    if (record) {
      collector.record("read", spec.label, response.elapsedMs);
    }
    return;
  }
  collector.recordError(
    `${worker.email} ${spec.label} returned ${response.status}`
  );
};

const executeHabitSettingWrite = async (
  env: ServerEnvironment,
  worker: WorkerContext,
  habit: SeededHabit,
  tomorrowDate: string,
  useReminder: boolean,
  record: boolean,
  collector: MetricCollector
) => {
  const operation = useReminder ? "setReminder" : "reviseGoal";
  const data = useReminder
    ? {
        habitId: habit.id,
        expectedVersion: habit.version,
        reminderTime: habit.reminderOn ? null : "18:00",
        requestKey: randomUUID(),
      }
    : {
        habitId: habit.id,
        expectedVersion: habit.version,
        effectiveFrom: tomorrowDate,
        dailyTarget: habit.targetToggle ? 60 : 65,
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        requestKey: randomUUID(),
      };
  const response = await invokeServerFn(env, operation, {
    cookie: worker.cookie,
    ip: worker.ip,
    data,
  });
  if (response.status === 200) {
    habit.version += 1;
    if (useReminder) {
      habit.reminderOn = !habit.reminderOn;
    } else {
      habit.targetToggle = !habit.targetToggle;
    }
    if (record) {
      collector.record("write", operation, response.elapsedMs);
    }
    return;
  }
  collector.recordError(
    `${worker.email} ${operation} returned ${response.status}`
  );
};

const executeEntryWrite = async (
  env: ServerEnvironment,
  worker: WorkerContext,
  habit: SeededHabit,
  tomorrowDate: string,
  opSlot: number,
  step: number,
  activeEntry: ActiveEntry | null,
  record: boolean,
  collector: MetricCollector
): Promise<{ nextEntry: ActiveEntry | null; advanceHabit: boolean }> => {
  if (activeEntry === null) {
    const response = await invokeServerFn(env, "createEntry", {
      cookie: worker.cookie,
      ip: worker.ip,
      data: {
        habitId: habit.id,
        activityDate: worker.accountDate,
        amount: 5,
        requestKey: randomUUID(),
      },
    });
    if (response.status === 200) {
      const kind = readStringAt(response.body, ["result", "kind"]);
      if (kind !== "created") {
        collector.recordError(
          `${worker.email} createEntry unexpected kind: ${kind}`
        );
      }
      if (record) {
        collector.record("write", "createEntry", response.elapsedMs);
      }
      return {
        nextEntry: {
          habitId: habit.id,
          entryId: readStringAt(response.body, ["result", "entry", "id"]),
          version: 1,
        },
        advanceHabit: false,
      };
    }
    collector.recordError(
      `${worker.email} createEntry returned ${response.status}`
    );
    return { nextEntry: null, advanceHabit: false };
  }

  if (activeEntry.version === 1) {
    const response = await invokeServerFn(env, "updateEntry", {
      cookie: worker.cookie,
      ip: worker.ip,
      data: {
        habitId: activeEntry.habitId,
        entryId: activeEntry.entryId,
        expectedVersion: activeEntry.version,
        activityDate: worker.accountDate,
        amount: 6,
        requestKey: randomUUID(),
      },
    });
    if (response.status === 200) {
      const kind = readStringAt(response.body, ["result", "kind"]);
      if (kind !== "applied") {
        collector.recordError(
          `${worker.email} updateEntry unexpected kind: ${kind}`
        );
      }
      if (record) {
        collector.record("write", "updateEntry", response.elapsedMs);
      }
      return {
        nextEntry: { ...activeEntry, version: 2 },
        advanceHabit: false,
      };
    }
    collector.recordError(
      `${worker.email} updateEntry returned ${response.status}`
    );
    return { nextEntry: activeEntry, advanceHabit: false };
  }

  if (opSlot === 9 && step % 30 === 29) {
    await executeHabitSettingWrite(
      env,
      worker,
      habit,
      tomorrowDate,
      step % 60 === 29,
      record,
      collector
    );
    return { nextEntry: activeEntry, advanceHabit: false };
  }

  const response = await invokeServerFn(env, "deleteEntry", {
    cookie: worker.cookie,
    ip: worker.ip,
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
      collector.recordError(
        `${worker.email} deleteEntry unexpected kind: ${kind}`
      );
    }
    if (record) {
      collector.record("write", "deleteEntry", response.elapsedMs);
    }
    return { nextEntry: null, advanceHabit: true };
  }
  collector.recordError(
    `${worker.email} deleteEntry returned ${response.status}`
  );
  return { nextEntry: activeEntry, advanceHabit: false };
};

const runWorkerPhase = async (
  env: ServerEnvironment,
  workers: readonly WorkerContext[],
  durationSeconds: number,
  thinkMs: number,
  record: boolean,
  collector: MetricCollector
) => {
  if (durationSeconds <= 0) {
    return;
  }
  const phaseEnd = performance.now() + durationSeconds * 1000;
  const [firstWorker] = workers;
  if (firstWorker === undefined) {
    return;
  }
  const tomorrowDate = addCalendarDays(firstWorker.accountDate, 1);

  await Promise.all(
    workers.map(async (worker, workerIndex) => {
      let step = workerIndex;
      let habitCursor = 0;
      let activeEntry: ActiveEntry | null = null;

      while (performance.now() < phaseEnd) {
        const opSlot = step % 10;
        const currentHabit = worker.habits[habitCursor % worker.habits.length];
        if (currentHabit === undefined) {
          throw new Error("Missing worker habit.");
        }
        try {
          if (opSlot <= 6) {
            await executeReadStep(
              env,
              worker,
              currentHabit.id,
              opSlot,
              record,
              collector
            );
          } else {
            const writeResult = await executeEntryWrite(
              env,
              worker,
              currentHabit,
              tomorrowDate,
              opSlot,
              step,
              activeEntry,
              record,
              collector
            );
            activeEntry = writeResult.nextEntry;
            if (writeResult.advanceHabit) {
              habitCursor += 1;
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
        await invokeServerFn(env, "deleteEntry", {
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
  env: ServerEnvironment,
  options: Options,
  password: string,
  accountDate: string,
  firstCookie: string
): Promise<WorkerContext[]> => {
  const workers: WorkerContext[] = [];
  for (let userIndex = 0; userIndex < options.users; userIndex += 1) {
    const email = `perf-${userIndex + 1}@example.test`;
    const ip = `198.51.100.${11 + userIndex}`;
    let cookie = firstCookie;
    if (userIndex > 0) {
      ({ cookie } = await signInAccount(env, email, password, ip));
    }
    const habitsResp = await invokeServerFn(env, "listHabits", { cookie, ip });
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
        targetToggle: false,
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
  const env: ServerEnvironment = {
    baseURL: `http://127.0.0.1:${port}`,
    trustedOrigin,
    serverFnIds,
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
      env,
      password,
      seeded.accountDate,
      server.serverStartupMs,
      server.coldHomeAnonymousMs
    );

    await verifyProductionAccessSpotCheck(
      env,
      password,
      cold.firstCookie,
      cold.firstHabitId,
      seeded.accountDate
    );

    const workers = await authenticateWorkers(
      env,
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
      env,
      workers,
      options.warmupSeconds,
      options.thinkMs,
      false,
      collector
    );
    await runWorkerPhase(
      env,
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
      productionAccessSpotCheck: "PASS",
      warm: {
        totalRequests: readsSummary.count + writesSummary.count,
        unexpectedErrorCount: unexpectedErrors.length,
        unexpectedErrors: unexpectedErrors.slice(0, 20),
        reads: readsSummary,
        writes: writesSummary,
        byOperation,
      },
      targets: {
        readP95TargetMs: 1000,
        writeP95TargetMs: 1000,
        readP95Pass: readsSummary.count > 0 && readsSummary.p95 <= 1000,
        writeP95Pass: writesSummary.count > 0 && writesSummary.p95 <= 1000,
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
    await stopProductionServer(child, stopped);
    await pool.end();
    if (databaseCreated) {
      await control.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
    }
    await control.end();
  }
};

await run();
