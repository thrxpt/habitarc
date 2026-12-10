/* eslint-disable no-await-in-loop, promise/avoid-new -- Sequential container lifecycle polling and child-process I/O bridging. */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { Pool } from "pg";

import { addCalendarDays } from "../src/calendar";
import { createDatabase } from "../src/server/database";
import { migrate } from "../src/server/migrate";
import { provisionAccounts } from "../src/server/provision";
import {
  assertIsolatedRecoveryTarget,
  compareMigrationJournal,
  computeRecoveryPointAgeHours,
  evaluateCloudSqlBackupState,
  evaluateRecoveryTiming,
} from "./recovery-audit";
import type {
  AppliedMigrationRow,
  CloudSqlBackupStateReport,
  ExpectedMigrationEntry,
} from "./recovery-audit";
import {
  allocatePort,
  invokeServerFn,
  loadProductionServerFunctionIds,
  readAt,
  readStringAt,
  signInAccount,
  sleep,
  startProductionServer,
  stopChildProcessGroup,
} from "./server-fn-client";
import type { ServerFnEndpoint, ServerFunctionName } from "./server-fn-client";

const DEFAULT_POSTGRES_IMAGE = "postgres:16-alpine";
const POSTGRES_READY_TIMEOUT_MS = 30_000;
const POSTGRES_POLL_MS = 250;
const CORRUPT_ARCHIVE_BYTES = 64;
const SECRET_BYTE_LENGTH = 48;
const PASSWORD_BYTE_LENGTH = 24;
const POOL_MAX_CONNECTIONS = 5;
const SOURCE_MANAGER_IP = "198.51.100.81";
const SOURCE_PARTICIPANT_A_IP = "198.51.100.82";
const SOURCE_PARTICIPANT_B_IP = "198.51.100.83";
const RESTORED_MANAGER_IP = "198.51.100.91";
const RESTORED_PARTICIPANT_A_IP = "198.51.100.92";
const RESTORED_PARTICIPANT_B_IP = "198.51.100.93";
const GCLOUD_PROJECT = "cpe-se-course-2026";
const GCLOUD_SQL_INSTANCE = "sd31d6c61-pg";
const ALL_WEEKDAYS = [1, 2, 3, 4, 5, 6, 7];
const WEEKDAY_SCHEDULE = [1, 2, 3, 4, 5];

const REQUIRED_EXTENSIONS = ["btree_gist"] as const;
const REQUIRED_TRIGGERS = [
  "user_timezone_check",
  "activity_template_preserve_measurement",
  "activity_entry_enforce_invariants",
] as const;
const REQUIRED_CONSTRAINTS = ["habit_no_overlapping_periods"] as const;
const TABLE_COUNT_KEYS = [
  "users",
  "sessions",
  "accounts",
  "templates",
  "habits",
  "goalRevisions",
  "activityEntries",
  "mutationReceipts",
] as const;

interface CliOptions {
  postgresImage: string;
  outputPath?: string;
  auditGcloud: boolean;
}

interface CommandResult {
  code: number;
  stdout: Buffer;
  stderr: Buffer;
  durationMs: number;
}

interface TableCounts {
  users: number;
  sessions: number;
  accounts: number;
  templates: number;
  habits: number;
  goalRevisions: number;
  activityEntries: number;
  mutationReceipts: number;
}

interface SeededTemplates {
  studyTemplateId: string;
  walkTemplateId: string;
  archivedTemplateId: string;
}

interface SeededSnapshot extends SeededTemplates {
  accountDate: string;
  tomorrowDate: string;
  participantACookie: string;
  accounts: {
    id: string;
    email: string;
    role: string;
    timezone: string;
  }[];
  studyHabitId: string;
  walkHabitId: string;
  participantBHabitId: string;
  studyEntry1Id: string;
  studyEntry1Key: string;
  studyEntry2Id: string;
  walkEntryId: string;
  participantBEntryId: string;
  counts: TableCounts;
}

const parseCliOptions = (): CliOptions => {
  const { values } = parseArgs({
    options: {
      "postgres-image": { type: "string" },
      output: { type: "string" },
      "audit-gcloud": { type: "boolean" },
    },
    strict: true,
  });
  return {
    postgresImage: values["postgres-image"] ?? DEFAULT_POSTGRES_IMAGE,
    outputPath: values.output,
    auditGcloud: values["audit-gcloud"] ?? false,
  };
};

const runCommand = async (
  command: string,
  args: readonly string[],
  stdinBuffer?: Buffer
): Promise<CommandResult> =>
  await new Promise((resolve, reject) => {
    const start = performance.now();
    const child = spawn(command, args, {
      stdio: [stdinBuffer === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdinError: Error | undefined;
    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0 && stdinError !== undefined) {
        reject(stdinError);
        return;
      }
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks),
        durationMs: Math.round(performance.now() - start),
      });
    });
    if (stdinBuffer !== undefined && child.stdin !== null) {
      // Truncated archives exit pg_restore before draining stdin, producing EPIPE.
      child.stdin.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code !== "EPIPE") {
          stdinError = error;
        }
      });
      child.stdin.end(stdinBuffer);
    }
  });

const runCheckedCommand = async (
  command: string,
  args: readonly string[],
  label: string,
  stdinBuffer?: Buffer
): Promise<CommandResult> => {
  const result = await runCommand(command, args, stdinBuffer);
  if (result.code !== 0) {
    throw new Error(
      `${label} failed (${result.code}): ${result.stderr.toString("utf-8").trim() || result.stdout.toString("utf-8").trim()}`
    );
  }
  return result;
};

const runPgRestore = async (
  targetContainer: string,
  archiveBuffer: Buffer
): Promise<CommandResult> =>
  await runCommand(
    "docker",
    [
      "exec",
      "-i",
      targetContainer,
      "pg_restore",
      "-U",
      "postgres",
      "-d",
      "habitarc",
      "--no-owner",
      "--no-acl",
      "--exit-on-error",
    ],
    archiveBuffer
  );

const readNumberAt = (root: unknown, path: readonly string[]): number => {
  const value = readAt(root, path);
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`Expected number at ${path.join(".")}`);
  }
  return value;
};

const readArrayAt = (root: unknown, path: readonly string[]): unknown[] => {
  const value = readAt(root, path);
  if (!Array.isArray(value)) {
    throw new TypeError(`Expected array at ${path.join(".")}`);
  }
  const items: unknown[] = [];
  for (const item of value) {
    items.push(item);
  }
  return items;
};

const findByStringAt = (
  items: readonly unknown[],
  path: readonly string[],
  expected: string
): unknown => {
  for (const item of items) {
    if (readStringAt(item, path) === expected) {
      return item;
    }
  }
  return undefined;
};

const readExpectedMigrations = async (): Promise<ExpectedMigrationEntry[]> => {
  const journalRaw = await readFile("drizzle/meta/_journal.json", "utf-8");
  const journal: unknown = JSON.parse(journalRaw);
  const rawEntries = readArrayAt(journal, ["entries"]);
  const expected: ExpectedMigrationEntry[] = [];
  for (const item of rawEntries) {
    const tag = readStringAt(item, ["tag"]);
    const when = readNumberAt(item, ["when"]);
    const sqlText = await readFile(`drizzle/${tag}.sql`, "utf-8");
    const hash = createHash("sha256").update(sqlText).digest("hex");
    expected.push({ tag, when, hash });
  }
  return expected;
};

const waitForPostgresReady = async (
  containerName: string,
  databaseUrl: string
): Promise<void> => {
  const deadline = performance.now() + POSTGRES_READY_TIMEOUT_MS;
  while (performance.now() < deadline) {
    const probe = await runCommand("docker", [
      "exec",
      containerName,
      "pg_isready",
      "-h",
      "127.0.0.1",
      "-U",
      "postgres",
      "-d",
      "habitarc",
    ]);
    if (probe.code === 0) {
      const checkPool = new Pool({ connectionString: databaseUrl, max: 1 });
      try {
        await checkPool.query("SELECT 1");
        return;
      } catch {
        // Retry until initdb restart finishes and TCP accepts queries.
      } finally {
        await checkPool.end();
      }
    }
    await sleep(POSTGRES_POLL_MS);
  }
  throw new Error(
    `PostgreSQL container ${containerName} did not become ready in time.`
  );
};

const startPostgresContainer = async (
  containerName: string,
  postgresImage: string
): Promise<string> => {
  await runCheckedCommand(
    "docker",
    [
      "run",
      "--detach",
      "--name",
      containerName,
      "--publish",
      "127.0.0.1::5432",
      "--env",
      "POSTGRES_HOST_AUTH_METHOD=trust",
      "--env",
      "POSTGRES_DB=habitarc",
      postgresImage,
    ],
    `Start ${containerName}`
  );
  const portOutput = await runCheckedCommand(
    "docker",
    ["port", containerName, "5432/tcp"],
    `Resolve port for ${containerName}`
  );
  const [firstLine] = portOutput.stdout
    .toString("utf-8")
    .trim()
    .split(/\r?\n/u);
  const mappedPort = firstLine?.split(":").at(-1);
  if (mappedPort === undefined || !/^\d+$/u.test(mappedPort)) {
    throw new Error(
      `Could not parse mapped port for ${containerName}: "${firstLine ?? ""}"`
    );
  }
  const databaseUrl = `postgresql://postgres@127.0.0.1:${mappedPort}/habitarc`;
  await waitForPostgresReady(containerName, databaseUrl);
  return databaseUrl;
};

const queryTableCounts = async (pool: Pool): Promise<TableCounts> => {
  const result = await pool.query<{
    users: number;
    sessions: number;
    accounts: number;
    templates: number;
    habits: number;
    goal_revisions: number;
    activity_entries: number;
    mutation_receipts: number;
  }>(`SELECT
    (SELECT count(*)::int FROM "user") AS users,
    (SELECT count(*)::int FROM "session") AS sessions,
    (SELECT count(*)::int FROM "account") AS accounts,
    (SELECT count(*)::int FROM activity_template) AS templates,
    (SELECT count(*)::int FROM habit) AS habits,
    (SELECT count(*)::int FROM goal_revision) AS goal_revisions,
    (SELECT count(*)::int FROM activity_entry) AS activity_entries,
    (SELECT count(*)::int FROM mutation_receipt) AS mutation_receipts`);
  const [row] = result.rows;
  if (row === undefined) {
    throw new Error("Could not query table counts.");
  }
  return {
    users: row.users,
    sessions: row.sessions,
    accounts: row.accounts,
    templates: row.templates,
    habits: row.habits,
    goalRevisions: row.goal_revisions,
    activityEntries: row.activity_entries,
    mutationReceipts: row.mutation_receipts,
  };
};

const assertTableCountsEqual = (
  expected: TableCounts,
  actual: TableCounts,
  label: string
): void => {
  for (const key of TABLE_COUNT_KEYS) {
    if (expected[key] !== actual[key]) {
      throw new Error(
        `${label} count mismatch for ${key}: expected ${expected[key]}, got ${actual[key]}.`
      );
    }
  }
};

const callCheckedServerFn = async (
  endpoint: ServerFnEndpoint,
  name: ServerFunctionName,
  cookie: string,
  ip: string,
  data?: unknown
) => {
  const response = await invokeServerFn(endpoint, name, { cookie, ip, data });
  if (response.status !== 200) {
    throw new Error(
      `${name} failed with status ${response.status}: ${JSON.stringify(response.body)}`
    );
  }
  return response.body;
};

const seedManagerTemplates = async (
  endpoint: ServerFnEndpoint,
  password: string
): Promise<SeededTemplates> => {
  const manager = await signInAccount(
    endpoint,
    "recovery-manager@example.test",
    password,
    SOURCE_MANAGER_IP
  );
  const createdStudyTemplate = await callCheckedServerFn(
    endpoint,
    "createTemplate",
    manager.cookie,
    SOURCE_MANAGER_IP,
    {
      name: "Focused Study",
      description: "Deep study blocks",
      unit: "minutes",
      entryMinimum: 5,
      entryMaximum: 60,
    }
  );
  const studyTemplateId = readStringAt(createdStudyTemplate, ["result", "id"]);
  const updatedStudyTemplate = await callCheckedServerFn(
    endpoint,
    "updateTemplate",
    manager.cookie,
    SOURCE_MANAGER_IP,
    {
      templateId: studyTemplateId,
      templateVersion: 1,
      name: "Focused Study",
      description: "Deep study blocks for coursework",
      unit: "minutes",
      entryMinimum: 5,
      entryMaximum: 60,
    }
  );
  if (readStringAt(updatedStudyTemplate, ["result", "kind"]) !== "saved") {
    throw new Error("Expected saved kind updating Focused Study template.");
  }

  const createdWalkTemplate = await callCheckedServerFn(
    endpoint,
    "createTemplate",
    manager.cookie,
    SOURCE_MANAGER_IP,
    {
      name: "Daily Walk",
      description: "Outdoor walking steps",
      unit: "counts",
      entryMinimum: 10,
      entryMaximum: 500,
    }
  );
  const walkTemplateId = readStringAt(createdWalkTemplate, ["result", "id"]);

  const createdArchivedTemplate = await callCheckedServerFn(
    endpoint,
    "createTemplate",
    manager.cookie,
    SOURCE_MANAGER_IP,
    {
      name: "Retired Stretch",
      description: "Short stretch break",
      unit: "minutes",
      entryMinimum: 5,
      entryMaximum: 30,
    }
  );
  const archivedTemplateId = readStringAt(createdArchivedTemplate, [
    "result",
    "id",
  ]);
  const archivedTemplateResult = await callCheckedServerFn(
    endpoint,
    "archiveTemplate",
    manager.cookie,
    SOURCE_MANAGER_IP,
    { templateId: archivedTemplateId, templateVersion: 1 }
  );
  if (readStringAt(archivedTemplateResult, ["result", "kind"]) !== "saved") {
    throw new Error("Expected saved kind archiving Retired Stretch template.");
  }
  return { studyTemplateId, walkTemplateId, archivedTemplateId };
};

const seedParticipantTracking = async (
  endpoint: ServerFnEndpoint,
  password: string,
  templates: SeededTemplates
) => {
  const participantA = await signInAccount(
    endpoint,
    "recovery-a@example.test",
    password,
    SOURCE_PARTICIPANT_A_IP
  );
  const workspace = await callCheckedServerFn(
    endpoint,
    "getTrackingWorkspace",
    participantA.cookie,
    SOURCE_PARTICIPANT_A_IP
  );
  const accountDate = readStringAt(workspace, [
    "result",
    "habitWorkspace",
    "accountDate",
  ]);
  const tomorrowDate = addCalendarDays(accountDate, 1);

  const studyHabitResp = await callCheckedServerFn(
    endpoint,
    "createHabit",
    participantA.cookie,
    SOURCE_PARTICIPANT_A_IP,
    {
      templateId: templates.studyTemplateId,
      templateVersion: 2,
      dailyTarget: 60,
      weekdays: ALL_WEEKDAYS,
    }
  );
  if (readStringAt(studyHabitResp, ["result", "kind"]) !== "created") {
    throw new Error("Expected created Focused Study habit.");
  }
  const studyHabitId = readStringAt(studyHabitResp, ["result", "habit", "id"]);

  const walkHabitResp = await callCheckedServerFn(
    endpoint,
    "createHabit",
    participantA.cookie,
    SOURCE_PARTICIPANT_A_IP,
    {
      templateId: templates.walkTemplateId,
      templateVersion: 1,
      dailyTarget: 300,
      weekdays: ALL_WEEKDAYS,
    }
  );
  if (readStringAt(walkHabitResp, ["result", "kind"]) !== "created") {
    throw new Error("Expected created Daily Walk habit.");
  }
  const walkHabitId = readStringAt(walkHabitResp, ["result", "habit", "id"]);

  const reminderResp = await callCheckedServerFn(
    endpoint,
    "setReminder",
    participantA.cookie,
    SOURCE_PARTICIPANT_A_IP,
    {
      habitId: studyHabitId,
      expectedVersion: 1,
      reminderTime: "08:30",
      requestKey: randomUUID(),
    }
  );
  if (readStringAt(reminderResp, ["result", "kind"]) !== "saved") {
    throw new Error("Expected saved reminder.");
  }

  const reviseResp = await callCheckedServerFn(
    endpoint,
    "reviseGoal",
    participantA.cookie,
    SOURCE_PARTICIPANT_A_IP,
    {
      habitId: studyHabitId,
      expectedVersion: 2,
      effectiveFrom: tomorrowDate,
      dailyTarget: 90,
      weekdays: WEEKDAY_SCHEDULE,
      requestKey: randomUUID(),
    }
  );
  if (readStringAt(reviseResp, ["result", "kind"]) !== "saved") {
    throw new Error("Expected saved goal revision.");
  }

  const studyEntry1Key = randomUUID();
  const studyEntry1Resp = await callCheckedServerFn(
    endpoint,
    "createEntry",
    participantA.cookie,
    SOURCE_PARTICIPANT_A_IP,
    {
      habitId: studyHabitId,
      activityDate: accountDate,
      amount: 25,
      requestKey: studyEntry1Key,
    }
  );
  const studyEntry1Id = readStringAt(studyEntry1Resp, [
    "result",
    "entry",
    "id",
  ]);

  const studyEntry2Resp = await callCheckedServerFn(
    endpoint,
    "createEntry",
    participantA.cookie,
    SOURCE_PARTICIPANT_A_IP,
    {
      habitId: studyHabitId,
      activityDate: accountDate,
      amount: 35,
      requestKey: randomUUID(),
    }
  );
  const studyEntry2Id = readStringAt(studyEntry2Resp, [
    "result",
    "entry",
    "id",
  ]);
  if (readNumberAt(studyEntry2Resp, ["result", "dailyTotal"]) !== 60) {
    throw new Error("Expected Focused Study Daily Total of 60.");
  }

  const walkEntryResp = await callCheckedServerFn(
    endpoint,
    "createEntry",
    participantA.cookie,
    SOURCE_PARTICIPANT_A_IP,
    {
      habitId: walkHabitId,
      activityDate: accountDate,
      amount: 250,
      requestKey: randomUUID(),
    }
  );
  const walkEntryId = readStringAt(walkEntryResp, ["result", "entry", "id"]);

  const participantB = await signInAccount(
    endpoint,
    "recovery-b@example.test",
    password,
    SOURCE_PARTICIPANT_B_IP
  );
  const bHabitResp = await callCheckedServerFn(
    endpoint,
    "createHabit",
    participantB.cookie,
    SOURCE_PARTICIPANT_B_IP,
    {
      templateId: templates.studyTemplateId,
      templateVersion: 2,
      dailyTarget: 30,
      weekdays: ALL_WEEKDAYS,
    }
  );
  const participantBHabitId = readStringAt(bHabitResp, [
    "result",
    "habit",
    "id",
  ]);
  const bEntryResp = await callCheckedServerFn(
    endpoint,
    "createEntry",
    participantB.cookie,
    SOURCE_PARTICIPANT_B_IP,
    {
      habitId: participantBHabitId,
      activityDate: accountDate,
      amount: 30,
      requestKey: randomUUID(),
    }
  );
  const participantBEntryId = readStringAt(bEntryResp, [
    "result",
    "entry",
    "id",
  ]);

  return {
    accountDate,
    tomorrowDate,
    participantACookie: participantA.cookie,
    studyHabitId,
    walkHabitId,
    participantBHabitId,
    studyEntry1Id,
    studyEntry1Key,
    studyEntry2Id,
    walkEntryId,
    participantBEntryId,
  };
};

const seedSourceJourney = async (
  sourcePool: Pool,
  endpoint: ServerFnEndpoint,
  password: string
): Promise<SeededSnapshot> => {
  const accountRows = await sourcePool.query<{
    id: string;
    email: string;
    role: string;
    timezone: string;
  }>(`SELECT id, email, role, timezone FROM "user" ORDER BY email`);
  const templates = await seedManagerTemplates(endpoint, password);
  const tracking = await seedParticipantTracking(endpoint, password, templates);
  const counts = await queryTableCounts(sourcePool);
  return {
    ...templates,
    ...tracking,
    accounts: accountRows.rows,
    counts,
  };
};

const assertCatalogContains = async (
  pool: Pool,
  queryText: string,
  required: readonly string[],
  label: string
): Promise<void> => {
  const rows = await pool.query<{ name: string }>(queryText);
  const present = new Set(rows.rows.map((row) => row.name));
  for (const name of required) {
    if (!present.has(name)) {
      throw new Error(`Missing restored ${label} ${name}.`);
    }
  }
};

const verifyDatabaseInvariants = async (
  targetPool: Pool,
  expectedMigrations: readonly ExpectedMigrationEntry[]
) => {
  const migrationRows = await targetPool.query<{
    hash: string;
    created_at: string;
  }>(
    `SELECT hash, created_at::text FROM drizzle.__drizzle_migrations ORDER BY id`
  );
  const applied: AppliedMigrationRow[] = migrationRows.rows.map((row) => ({
    hash: row.hash,
    createdAt: Number(row.created_at),
  }));
  const migrationCheck = compareMigrationJournal(expectedMigrations, applied);
  if (!migrationCheck.matches) {
    throw new Error(
      `Restored migration journal mismatch: ${JSON.stringify(migrationCheck)}`
    );
  }
  await assertCatalogContains(
    targetPool,
    `SELECT extname AS name FROM pg_extension`,
    REQUIRED_EXTENSIONS,
    "extension"
  );
  await assertCatalogContains(
    targetPool,
    `SELECT tgname AS name FROM pg_trigger WHERE NOT tgisinternal`,
    REQUIRED_TRIGGERS,
    "trigger"
  );
  await assertCatalogContains(
    targetPool,
    `SELECT conname AS name FROM pg_constraint`,
    REQUIRED_CONSTRAINTS,
    "constraint"
  );

  return {
    migrationCheck,
    extensions: [...REQUIRED_EXTENSIONS],
    triggers: [...REQUIRED_TRIGGERS],
    constraints: [...REQUIRED_CONSTRAINTS],
  };
};

const verifyPreBackupSession = async (
  endpoint: ServerFnEndpoint,
  snapshot: SeededSnapshot
): Promise<void> => {
  const preBackupSessionResp = await fetch(
    `${endpoint.baseURL}/api/auth/get-session`,
    {
      headers: {
        cookie: snapshot.participantACookie,
        origin: endpoint.trustedOrigin,
        "x-forwarded-for": RESTORED_PARTICIPANT_A_IP,
      },
    }
  );
  if (preBackupSessionResp.status !== 200) {
    throw new Error(
      `Pre-backup session failed after restore (${preBackupSessionResp.status}).`
    );
  }
  const preBackupSession: unknown = await preBackupSessionResp.json();
  if (
    readStringAt(preBackupSession, ["user", "email"]) !==
      "recovery-a@example.test" ||
    readStringAt(preBackupSession, ["user", "role"]) !== "participant" ||
    readStringAt(preBackupSession, ["user", "timezone"]) !== "Asia/Bangkok"
  ) {
    throw new Error("Restored session identity did not match Participant A.");
  }
};

const verifyRestoredTemplates = async (
  endpoint: ServerFnEndpoint,
  managerCookie: string,
  snapshot: SeededSnapshot,
  targetPool: Pool
): Promise<void> => {
  const templatesResp = await callCheckedServerFn(
    endpoint,
    "listTemplates",
    managerCookie,
    RESTORED_MANAGER_IP
  );
  const templateItems = readArrayAt(templatesResp, ["result", "items"]);
  if (templateItems.length !== 2) {
    throw new Error("Expected 2 active templates after restore.");
  }
  const studyTemplate = findByStringAt(
    templateItems,
    ["id"],
    snapshot.studyTemplateId
  );
  if (
    studyTemplate === undefined ||
    readStringAt(studyTemplate, ["description"]) !==
      "Deep study blocks for coursework" ||
    readNumberAt(studyTemplate, ["version"]) !== 2 ||
    readAt(studyTemplate, ["measurementLocked"]) !== true
  ) {
    throw new Error("Restored Focused Study template metadata mismatch.");
  }
  const archivedRows = await targetPool.query<{ archived_at: Date | null }>(
    `SELECT archived_at FROM activity_template WHERE id = $1`,
    [snapshot.archivedTemplateId]
  );
  const [archivedRow] = archivedRows.rows;
  if (archivedRow === undefined || archivedRow.archived_at === null) {
    throw new Error("Expected Retired Stretch template to remain archived.");
  }
};

const verifyHabitHistoryEntries = async (
  endpoint: ServerFnEndpoint,
  cookie: string,
  ip: string,
  habitId: string,
  accountDate: string,
  expectedEntries: readonly [string, number][],
  expectedStreaks?: { current: number; longest: number }
): Promise<void> => {
  const history = await callCheckedServerFn(
    endpoint,
    "getHistory",
    cookie,
    ip,
    {
      habitId,
    }
  );
  if (
    expectedStreaks !== undefined &&
    (readNumberAt(history, ["result", "history", "streaks", "current"]) !==
      expectedStreaks.current ||
      readNumberAt(history, ["result", "history", "streaks", "longest"]) !==
        expectedStreaks.longest)
  ) {
    throw new Error(`Restored streaks mismatch for habit ${habitId}.`);
  }
  const historyDays = readArrayAt(history, ["result", "history", "days"]);
  const todayHistory = findByStringAt(historyDays, ["date"], accountDate);
  const entries = readArrayAt(todayHistory, ["entries"]);
  if (entries.length !== expectedEntries.length) {
    throw new Error(
      `Expected ${expectedEntries.length} entries for ${habitId}, got ${entries.length}.`
    );
  }
  const entryMap = new Map<string, number>();
  for (const entry of entries) {
    entryMap.set(readStringAt(entry, ["id"]), readNumberAt(entry, ["amount"]));
  }
  for (const [entryId, amount] of expectedEntries) {
    if (entryMap.get(entryId) !== amount) {
      throw new Error(
        `Entry ${entryId} expected ${amount}, got ${entryMap.get(entryId)}.`
      );
    }
  }
};

const verifyRestoredTrackingAndReports = async (
  endpoint: ServerFnEndpoint,
  participantACookie: string,
  snapshot: SeededSnapshot
): Promise<void> => {
  const workspace = await callCheckedServerFn(
    endpoint,
    "getTrackingWorkspace",
    participantACookie,
    RESTORED_PARTICIPANT_A_IP
  );
  const habitItems = readArrayAt(workspace, [
    "result",
    "habitWorkspace",
    "items",
  ]);
  if (habitItems.length !== 2) {
    throw new Error("Expected 2 Participant A habits after restore.");
  }
  const studyHabit = findByStringAt(habitItems, ["id"], snapshot.studyHabitId);
  if (
    studyHabit === undefined ||
    readNumberAt(studyHabit, ["version"]) !== 3 ||
    readStringAt(studyHabit, ["reminderTime"]) !== "08:30" ||
    readNumberAt(studyHabit, ["goal", "dailyTarget"]) !== 60 ||
    readNumberAt(studyHabit, ["pendingGoal", "dailyTarget"]) !== 90 ||
    readStringAt(studyHabit, ["pendingGoal", "effectiveFrom"]) !==
      snapshot.tomorrowDate
  ) {
    throw new Error("Restored Focused Study habit state mismatch.");
  }
  const walkHabit = findByStringAt(habitItems, ["id"], snapshot.walkHabitId);
  if (
    walkHabit === undefined ||
    readNumberAt(walkHabit, ["goal", "dailyTarget"]) !== 300
  ) {
    throw new Error("Restored Daily Walk habit state mismatch.");
  }

  await verifyHabitHistoryEntries(
    endpoint,
    participantACookie,
    RESTORED_PARTICIPANT_A_IP,
    snapshot.studyHabitId,
    snapshot.accountDate,
    [
      [snapshot.studyEntry1Id, 25],
      [snapshot.studyEntry2Id, 35],
    ],
    { current: 1, longest: 1 }
  );
  await verifyHabitHistoryEntries(
    endpoint,
    participantACookie,
    RESTORED_PARTICIPANT_A_IP,
    snapshot.walkHabitId,
    snapshot.accountDate,
    [[snapshot.walkEntryId, 250]]
  );

  for (const windowDays of [7, 30] as const) {
    const report = await callCheckedServerFn(
      endpoint,
      "getReport",
      participantACookie,
      RESTORED_PARTICIPANT_A_IP,
      { habitId: snapshot.studyHabitId, windowDays }
    );
    if (
      readNumberAt(report, ["result", "report", "streaks", "current"]) !== 1 ||
      readNumberAt(report, ["result", "report", "streaks", "longest"]) !== 1
    ) {
      throw new Error(`Restored ${windowDays}-day report streaks mismatch.`);
    }
  }
};

const verifyRestoredAccessAndMutations = async (
  endpoint: ServerFnEndpoint,
  participantACookie: string,
  participantBCookie: string,
  managerCookie: string,
  snapshot: SeededSnapshot
) => {
  const crossRead = await invokeServerFn(endpoint, "getHistory", {
    cookie: participantBCookie,
    ip: RESTORED_PARTICIPANT_B_IP,
    data: { habitId: snapshot.studyHabitId },
  });
  if (crossRead.status !== 404) {
    throw new Error(`Expected cross-Participant 404, got ${crossRead.status}.`);
  }

  const managerHabitDenied = await invokeServerFn(endpoint, "listHabits", {
    cookie: managerCookie,
    ip: RESTORED_MANAGER_IP,
  });
  if (managerHabitDenied.status !== 403) {
    throw new Error(
      `Expected Program Manager listHabits 403, got ${managerHabitDenied.status}.`
    );
  }

  const replayResp = await callCheckedServerFn(
    endpoint,
    "createEntry",
    participantACookie,
    RESTORED_PARTICIPANT_A_IP,
    {
      habitId: snapshot.studyHabitId,
      activityDate: snapshot.accountDate,
      amount: 25,
      requestKey: snapshot.studyEntry1Key,
    }
  );
  if (
    readStringAt(replayResp, ["result", "kind"]) !== "replayed" ||
    readStringAt(replayResp, ["result", "entry", "id"]) !==
      snapshot.studyEntry1Id ||
    readNumberAt(replayResp, ["result", "dailyTotal"]) !== 60
  ) {
    throw new Error(
      "Post-restore mutation_receipt replay verification failed."
    );
  }

  const duplicateHabitResp = await callCheckedServerFn(
    endpoint,
    "createHabit",
    participantACookie,
    RESTORED_PARTICIPANT_A_IP,
    {
      templateId: snapshot.studyTemplateId,
      templateVersion: 2,
      dailyTarget: 45,
      weekdays: ALL_WEEKDAYS,
    }
  );
  if (
    readStringAt(duplicateHabitResp, ["result", "kind"]) !== "existing" ||
    readStringAt(duplicateHabitResp, ["result", "habit", "id"]) !==
      snapshot.studyHabitId
  ) {
    throw new Error("Post-restore active-Habit uniqueness check failed.");
  }

  const postRestoreCreate = await callCheckedServerFn(
    endpoint,
    "createEntry",
    participantACookie,
    RESTORED_PARTICIPANT_A_IP,
    {
      habitId: snapshot.studyHabitId,
      activityDate: snapshot.accountDate,
      amount: 15,
      requestKey: randomUUID(),
    }
  );
  if (
    readStringAt(postRestoreCreate, ["result", "kind"]) !== "created" ||
    readNumberAt(postRestoreCreate, ["result", "dailyTotal"]) !== 75
  ) {
    throw new Error("Post-restore entry creation failed.");
  }
  const postRestoreEntryId = readStringAt(postRestoreCreate, [
    "result",
    "entry",
    "id",
  ]);
  await verifyHabitHistoryEntries(
    endpoint,
    participantACookie,
    RESTORED_PARTICIPANT_A_IP,
    snapshot.studyHabitId,
    snapshot.accountDate,
    [
      [snapshot.studyEntry1Id, 25],
      [snapshot.studyEntry2Id, 35],
      [postRestoreEntryId, 15],
    ]
  );

  const signOutResp = await fetch(`${endpoint.baseURL}/api/auth/sign-out`, {
    method: "POST",
    headers: {
      cookie: participantBCookie,
      origin: endpoint.trustedOrigin,
      "content-type": "application/json",
      "x-forwarded-for": RESTORED_PARTICIPANT_B_IP,
    },
    body: "{}",
  });
  if (signOutResp.status !== 200) {
    throw new Error(`Post-restore sign-out failed (${signOutResp.status}).`);
  }
  const revokedRead = await invokeServerFn(endpoint, "getTrackingWorkspace", {
    cookie: participantBCookie,
    ip: RESTORED_PARTICIPANT_B_IP,
  });
  if (revokedRead.status !== 401) {
    throw new Error(
      `Expected 401 after post-restore sign-out, got ${revokedRead.status}.`
    );
  }

  return postRestoreEntryId;
};

const verifyRestoredJourney = async (
  endpoint: ServerFnEndpoint,
  password: string,
  snapshot: SeededSnapshot,
  targetPool: Pool
) => {
  await verifyPreBackupSession(endpoint, snapshot);
  const restoredManager = await signInAccount(
    endpoint,
    "recovery-manager@example.test",
    password,
    RESTORED_MANAGER_IP
  );
  const restoredA = await signInAccount(
    endpoint,
    "recovery-a@example.test",
    password,
    RESTORED_PARTICIPANT_A_IP
  );
  const restoredB = await signInAccount(
    endpoint,
    "recovery-b@example.test",
    password,
    RESTORED_PARTICIPANT_B_IP
  );

  await verifyRestoredTemplates(
    endpoint,
    restoredManager.cookie,
    snapshot,
    targetPool
  );
  await verifyRestoredTrackingAndReports(endpoint, restoredA.cookie, snapshot);
  await verifyHabitHistoryEntries(
    endpoint,
    restoredB.cookie,
    RESTORED_PARTICIPANT_B_IP,
    snapshot.participantBHabitId,
    snapshot.accountDate,
    [[snapshot.participantBEntryId, 30]],
    { current: 1, longest: 1 }
  );
  const postRestoreEntryId = await verifyRestoredAccessAndMutations(
    endpoint,
    restoredA.cookie,
    restoredB.cookie,
    restoredManager.cookie,
    snapshot
  );

  return {
    preBackupSessionPreserved: true,
    freshLoginAndLogoutVerified: true,
    templatesVerifiedCount: 3,
    studyHabitId: snapshot.studyHabitId,
    walkHabitId: snapshot.walkHabitId,
    participantBHabitId: snapshot.participantBHabitId,
    verifiedEntryAmounts: {
      [snapshot.studyEntry1Id]: 25,
      [snapshot.studyEntry2Id]: 35,
      [snapshot.walkEntryId]: 250,
      [snapshot.participantBEntryId]: 30,
    },
    receiptReplayVerified: true,
    activeHabitUniquenessVerified: true,
    crossParticipant404Verified: true,
    managerForbidden403Verified: true,
    postRestoreEntryId,
    postRestoreDailyTotal: 75,
  };
};

const captureBackupArchive = async (sourceContainer: string) => {
  const backupTimestamp = new Date().toISOString();
  const drillStartMs = performance.now();
  const dumpResult = await runCheckedCommand(
    "docker",
    [
      "exec",
      sourceContainer,
      "pg_dump",
      "-U",
      "postgres",
      "-d",
      "habitarc",
      "--format=custom",
      "--no-owner",
      "--no-acl",
    ],
    "Create pg_dump backup archive"
  );
  const backupSha256 = createHash("sha256")
    .update(dumpResult.stdout)
    .digest("hex");
  return {
    backupTimestamp,
    drillStartMs,
    archiveBuffer: dumpResult.stdout,
    backupSha256,
    durationMs: dumpResult.durationMs,
  };
};

const verifySourceNonInterference = async (
  sourcePool: Pool,
  preBackupCounts: TableCounts,
  postRestoreEntryId: string
) => {
  const postDrillCounts = await queryTableCounts(sourcePool);
  assertTableCountsEqual(
    preBackupCounts,
    postDrillCounts,
    "Source database non-interference"
  );
  const leakedEntry = await sourcePool.query<{ id: string }>(
    `SELECT id FROM activity_entry WHERE id = $1`,
    [postRestoreEntryId]
  );
  if (leakedEntry.rows.length > 0) {
    throw new Error(
      "Post-restore entry unexpectedly appeared in source database."
    );
  }
  return {
    preBackupCounts,
    postDrillCounts,
    postRestoreEntryAbsentInSource: true,
  };
};

const runReadOnlyCloudSqlAudit = async (): Promise<{
  evaluated: CloudSqlBackupStateReport;
  backupsListAccess: { authorized: boolean; diagnostic: string | null };
}> => {
  const describeResult = await runCheckedCommand(
    "gcloud",
    [
      "sql",
      "instances",
      "describe",
      GCLOUD_SQL_INSTANCE,
      "--project",
      GCLOUD_PROJECT,
      "--quiet",
      "--format=json",
    ],
    "Read-only Cloud SQL instance describe"
  );
  const operationsResult = await runCheckedCommand(
    "gcloud",
    [
      "sql",
      "operations",
      "list",
      "--instance",
      GCLOUD_SQL_INSTANCE,
      "--project",
      GCLOUD_PROJECT,
      "--quiet",
      "--limit",
      "25",
      "--format=json",
    ],
    "Read-only Cloud SQL operations list"
  );
  const backupsListResult = await runCommand("gcloud", [
    "sql",
    "backups",
    "list",
    "--instance",
    GCLOUD_SQL_INSTANCE,
    "--project",
    GCLOUD_PROJECT,
    "--quiet",
    "--limit",
    "5",
    "--format=json",
  ]);
  const instanceJson: unknown = JSON.parse(
    describeResult.stdout.toString("utf-8")
  );
  const operationsJson: unknown = JSON.parse(
    operationsResult.stdout.toString("utf-8")
  );
  const evaluated = evaluateCloudSqlBackupState(
    instanceJson,
    operationsJson,
    new Date().toISOString()
  );
  const diagnostic =
    backupsListResult.code === 0
      ? null
      : (backupsListResult.stderr.toString("utf-8").trim().split(/\r?\n/u)[0] ??
        "Backup list command failed");
  return {
    evaluated,
    backupsListAccess: {
      authorized: backupsListResult.code === 0,
      diagnostic,
    },
  };
};

const redactSecrets = (
  message: string,
  secret: string,
  password: string
): string =>
  message.replaceAll(secret, "[redacted]").replaceAll(password, "[redacted]");

const main = async () => {
  const options = parseCliOptions();
  if (!existsSync("dist/server/server.js")) {
    throw new Error("Missing dist/server/server.js; run `vp run build` first.");
  }

  const serverFnIds = await loadProductionServerFunctionIds();
  const expectedMigrations = await readExpectedMigrations();
  const headCommitResult = await runCheckedCommand(
    "git",
    ["rev-parse", "HEAD"],
    "Resolve Git HEAD"
  );
  const commit = headCommitResult.stdout.toString("utf-8").trim();

  const runId = randomUUID();
  const sourceContainer = `habitarc-recovery-${runId}-source`;
  const targetContainer = `habitarc-recovery-${runId}-restored`;
  const secret = randomBytes(SECRET_BYTE_LENGTH).toString("base64");
  const password = randomBytes(PASSWORD_BYTE_LENGTH).toString("base64url");
  const trustedOrigin = "https://habitarc.example";

  let sourcePool: Pool | undefined;
  let targetPool: Pool | undefined;
  let sourceApp: { child: ChildProcess; stopped: Promise<void> } | undefined;
  let targetApp: { child: ChildProcess; stopped: Promise<void> } | undefined;

  try {
    const sourceDatabaseUrl = await startPostgresContainer(
      sourceContainer,
      options.postgresImage
    );
    sourcePool = new Pool({
      connectionString: sourceDatabaseUrl,
      max: POOL_MAX_CONNECTIONS,
    });
    await migrate(sourcePool);
    await provisionAccounts(
      createDatabase(sourcePool),
      { baseURL: trustedOrigin, secret, production: true, proxy: "cloud-run" },
      [
        {
          name: "Recovery Participant A",
          email: "recovery-a@example.test",
          password,
          role: "participant",
          timezone: "Asia/Bangkok",
        },
        {
          name: "Recovery Participant B",
          email: "recovery-b@example.test",
          password,
          role: "participant",
          timezone: "Asia/Bangkok",
        },
        {
          name: "Recovery Manager",
          email: "recovery-manager@example.test",
          password,
          role: "program-manager",
          timezone: "Asia/Bangkok",
        },
      ]
    );

    const sourceAppPort = await allocatePort();
    sourceApp = await startProductionServer(
      sourceAppPort,
      sourceDatabaseUrl,
      trustedOrigin,
      secret,
      "habitarc-recovery-source"
    );
    const sourceEndpoint: ServerFnEndpoint = {
      baseURL: `http://127.0.0.1:${sourceAppPort}`,
      trustedOrigin,
      ids: serverFnIds,
    };
    const snapshot = await seedSourceJourney(
      sourcePool,
      sourceEndpoint,
      password
    );
    await stopChildProcessGroup(sourceApp.child, sourceApp.stopped);
    sourceApp = undefined;

    const backup = await captureBackupArchive(sourceContainer);
    const targetDatabaseUrl = await startPostgresContainer(
      targetContainer,
      options.postgresImage
    );
    assertIsolatedRecoveryTarget({
      sourceDatabaseUrl,
      targetDatabaseUrl,
      targetIdentifier: targetContainer,
    });

    const corruptAttempt = await runPgRestore(
      targetContainer,
      backup.archiveBuffer.subarray(0, CORRUPT_ARCHIVE_BYTES)
    );
    if (corruptAttempt.code === 0) {
      throw new Error(
        "Simulated corrupt backup archive unexpectedly succeeded."
      );
    }
    const corruptDiagnostic =
      corruptAttempt.stderr.toString("utf-8").trim().split(/\r?\n/u)[0] ??
      "pg_restore exited non-zero";

    if (targetContainer === sourceContainer) {
      throw new Error("Target container must never equal source container.");
    }
    await runCheckedCommand(
      "docker",
      [
        "exec",
        targetContainer,
        "psql",
        "-U",
        "postgres",
        "-d",
        "postgres",
        "-v",
        "ON_ERROR_STOP=1",
        "-c",
        "DROP DATABASE IF EXISTS habitarc;",
        "-c",
        "CREATE DATABASE habitarc;",
      ],
      "Reset isolated target database before retry"
    );

    const intactRestore = await runPgRestore(
      targetContainer,
      backup.archiveBuffer
    );
    if (intactRestore.code !== 0) {
      throw new Error(
        `Restore intact pg_dump archive failed (${intactRestore.code}): ${intactRestore.stderr.toString("utf-8").trim()}`
      );
    }

    targetPool = new Pool({
      connectionString: targetDatabaseUrl,
      max: POOL_MAX_CONNECTIONS,
    });
    // Verify raw pg_restore invariants and counts BEFORE running migrate() for idempotency.
    const rawRestoreSchema = await verifyDatabaseInvariants(
      targetPool,
      expectedMigrations
    );
    const restoredPreWriteCounts = await queryTableCounts(targetPool);
    assertTableCountsEqual(
      snapshot.counts,
      restoredPreWriteCounts,
      "Restored target database"
    );
    await migrate(targetPool);
    const postMigrateSchema = await verifyDatabaseInvariants(
      targetPool,
      expectedMigrations
    );

    const targetAppPort = await allocatePort();
    targetApp = await startProductionServer(
      targetAppPort,
      targetDatabaseUrl,
      trustedOrigin,
      secret,
      "habitarc-recovery-restored"
    );
    const targetEndpoint: ServerFnEndpoint = {
      baseURL: `http://127.0.0.1:${targetAppPort}`,
      trustedOrigin,
      ids: serverFnIds,
    };
    const restoredJourney = await verifyRestoredJourney(
      targetEndpoint,
      password,
      snapshot,
      targetPool
    );
    const sourceNonInterference = await verifySourceNonInterference(
      sourcePool,
      snapshot.counts,
      restoredJourney.postRestoreEntryId
    );

    await stopChildProcessGroup(targetApp.child, targetApp.stopped);
    targetApp = undefined;

    const totalDrillDurationMs = Math.round(
      performance.now() - backup.drillStartMs
    );
    const recoveryPointAgeHours =
      computeRecoveryPointAgeHours(
        backup.backupTimestamp,
        new Date().toISOString()
      ) ?? 0;
    const intactRestoreTiming = evaluateRecoveryTiming({
      restoreDurationMs: Math.max(1, intactRestore.durationMs),
      recoveryPointAgeHours,
    });
    const totalDrillTiming = evaluateRecoveryTiming({
      restoreDurationMs: Math.max(1, totalDrillDurationMs),
      recoveryPointAgeHours,
    });
    const cloudSqlAudit = options.auditGcloud
      ? await runReadOnlyCloudSqlAudit()
      : null;

    const report = {
      commit,
      postgresImage: options.postgresImage,
      backup: {
        timestamp: backup.backupTimestamp,
        format: "pg_dump --format=custom --no-owner --no-acl",
        sizeBytes: backup.archiveBuffer.length,
        sha256: backup.backupSha256,
        durationMs: backup.durationMs,
      },
      isolation: {
        sourceContainer,
        targetContainer,
        sourcePort: Number(new URL(sourceDatabaseUrl).port),
        targetPort: Number(new URL(targetDatabaseUrl).port),
        assessedDbTouched: false,
      },
      simulatedFailureAndRetry: {
        attempt: 1,
        simulatedFailure: "truncated-backup-archive",
        truncatedBytes: CORRUPT_ARCHIVE_BYTES,
        exitCode: corruptAttempt.code,
        durationMs: corruptAttempt.durationMs,
        diagnostic: corruptDiagnostic,
        retryReset:
          "DROP DATABASE / CREATE DATABASE on isolated target container",
      },
      intactRestore: {
        exitCode: intactRestore.code,
        durationMs: intactRestore.durationMs,
      },
      schemaVerification: {
        rawRestoreVerifiedBeforeMigrate: true,
        postMigrateIdempotencyVerified:
          postMigrateSchema.migrationCheck.matches,
        ...rawRestoreSchema,
      },
      restoredJourneyVerification: {
        accounts: snapshot.accounts,
        ...restoredJourney,
        restoredPreWriteCounts,
      },
      sourceNonInterference,
      timingTargets: {
        intactRestore: intactRestoreTiming,
        totalDrillIncludingFailureAndRetry: totalDrillTiming,
      },
      cloudSqlAudit,
    };

    const jsonOutput = `${JSON.stringify(report, null, 2)}\n`;
    if (options.outputPath !== undefined) {
      await writeFile(options.outputPath, jsonOutput, "utf-8");
    }
    process.stdout.write(jsonOutput);

    if (!intactRestoreTiming.passesTargets || !totalDrillTiming.passesTargets) {
      process.exitCode = 1;
    }
  } catch (error) {
    const raw =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    throw new Error(redactSecrets(raw, secret, password), { cause: error });
  } finally {
    await Promise.allSettled([
      stopChildProcessGroup(sourceApp?.child, sourceApp?.stopped),
      stopChildProcessGroup(targetApp?.child, targetApp?.stopped),
      sourcePool?.end(),
      targetPool?.end(),
      runCommand("docker", ["rm", "--force", "--volumes", sourceContainer]),
      runCommand("docker", ["rm", "--force", "--volumes", targetContainer]),
    ]);
  }
};

await main();
