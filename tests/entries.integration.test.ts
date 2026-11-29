/* eslint-disable promise/avoid-new -- Promises bridge Node process and socket events in HTTP integration tests. */
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:net";

import { defaultSerovalDeserializerPlugins } from "@tanstack/react-router/ssr/server";
import { Pool } from "pg";
import { fromCrossJSON, toJSONAsync } from "seroval";
import type { SerovalNode } from "seroval";
import { afterAll, beforeAll, beforeEach, expect, test } from "vite-plus/test";

import { addCalendarDays } from "../src/calendar";
import type { Identity } from "../src/identity";
import { createAuthentication } from "../src/server/auth";
import { createDatabase } from "../src/server/database";
import { createEntryService } from "../src/server/entries";
import { createHabitService } from "../src/server/habits";
import { migrate } from "../src/server/migrate";
import { provisionAccounts } from "../src/server/provision";
import { createTemplateService } from "../src/server/templates";

const databaseURL = process.env.TEST_DATABASE_URL;
if (databaseURL === undefined || databaseURL.length === 0) {
  throw new Error(
    "TEST_DATABASE_URL must name a disposable PostgreSQL database."
  );
}

const databaseName = `entries_${randomUUID().replaceAll("-", "")}`;
const isolatedURL = new URL(databaseURL);
isolatedURL.pathname = `/${databaseName}`;

const readStringAt = (root: unknown, path: readonly string[]): string => {
  let current: unknown = root;
  for (const segment of path) {
    if (typeof current !== "object" || current === null) {
      throw new TypeError(`Expected object while reading ${path.join(".")}`);
    }
    current = Object.getOwnPropertyDescriptor(current, segment)?.value;
  }
  if (typeof current !== "string") {
    throw new TypeError(`Expected string at ${path.join(".")}`);
  }
  return current;
};

const control = new Pool({ connectionString: databaseURL });
const pool = new Pool({ connectionString: isolatedURL.toString(), max: 5 });
const otherPool = new Pool({
  connectionString: isolatedURL.toString(),
  max: 5,
});

const database = createDatabase(pool);
const otherDatabase = createDatabase(otherPool);

const config = {
  baseURL: "https://habitarc.example",
  secret: randomBytes(48).toString("base64"),
  production: true,
  proxy: "cloud-run" as const,
};

const password = randomBytes(24).toString("base64url");
const accounts = [
  {
    name: "Participant A",
    email: "a@example.test",
    password,
    role: "participant",
    timezone: "Asia/Bangkok",
  },
  {
    name: "Participant B",
    email: "b@example.test",
    password,
    role: "participant",
    timezone: "America/Los_Angeles",
  },
  {
    name: "Program Manager M",
    email: "m@example.test",
    password,
    role: "program-manager",
  },
];

const auth = createAuthentication(database, config);
const templates = createTemplateService(database);
const habits = createHabitService(database);
const entries = createEntryService(database);
const otherEntries = createEntryService(otherDatabase);

let participantA: Identity;
let participantB: Identity;
let managerM: Identity;

const cookieFrom = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");

const signInIdentity = async (email: string): Promise<Identity> => {
  const response = await auth.handle(
    new Request(`${config.baseURL}/api/auth/sign-in/email`, {
      method: "POST",
      headers: {
        origin: config.baseURL,
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.7",
      },
      body: JSON.stringify({ email, password }),
    })
  );
  if (response.status !== 200) {
    throw new Error(`Expected sign in to succeed for ${email}`);
  }
  const identity = await auth.identity(
    new Headers({ cookie: cookieFrom(response) })
  );
  if (!identity) {
    throw new Error(`Expected identity for ${email}`);
  }
  return identity;
};

const createStudyTemplate = async () =>
  await templates.createTemplate(managerM, {
    name: "Focused Study",
    description: "Deep coursework blocks",
    unit: "minutes",
    entryMinimum: 5,
    entryMaximum: 45,
  });

const createCountTemplate = async () =>
  await templates.createTemplate(managerM, {
    name: "Practice Problems",
    description: "Solved exercises",
    unit: "counts",
    entryMinimum: 1,
    entryMaximum: 1_000_000,
  });

test("AC-F08-2: retiring a template blocks new Habits while existing entries and bounds persist", async () => {
  const activityDate = "2026-11-16";
  const now = () => new Date(`${activityDate}T12:00:00+07:00`);
  const creator = createHabitService(database, { now });
  const activity = createEntryService(otherDatabase, { now });
  const published = await createStudyTemplate();
  const edit = {
    ...published,
    templateId: published.id,
    templateVersion: published.version,
  };
  await expect(
    templates.updateTemplate(managerM, { ...edit, entryMaximum: 4 })
  ).rejects.toMatchObject({ status: 400 });
  const updated = await templates.updateTemplate(managerM, {
    ...edit,
    entryMaximum: 30,
  });
  const selection = {
    templateId: updated.id,
    templateVersion: updated.version,
  };
  const habitDraft = { ...selection, dailyTarget: 60, weekdays: [1] };
  const { habit } = await creator.createHabit(participantA, habitDraft);
  const entryDraft = { habitId: habit.id, activityDate };
  const original = await activity.createEntry(participantA, {
    ...entryDraft,
    amount: 25,
    requestKey: randomUUID(),
  });

  await templates.archiveTemplate(managerM, selection);
  await expect(
    creator.createHabit(participantB, habitDraft)
  ).rejects.toMatchObject({
    status: 409,
  });
  await expect(
    activity.createEntry(participantA, {
      ...entryDraft,
      amount: 31,
      requestKey: randomUUID(),
    })
  ).rejects.toMatchObject({ status: 400 });
  await expect(
    activity.createEntry(participantA, {
      ...entryDraft,
      amount: 30,
      requestKey: randomUUID(),
    })
  ).resolves.toMatchObject({ kind: "created", dailyTotal: 55 });

  const history = await activity.getHistory(participantA, {
    habitId: habit.id,
  });
  expect(
    history.days[0]?.entries.find((entry) => entry.id === original.entry.id)
  ).toMatchObject({ amount: 25, activityDate });
});

test("AC-F07-1/3: tomorrow's target and weekdays apply only from their effective date", async () => {
  let instant = new Date("2026-11-15T12:00:00+07:00");
  const now = () => instant;
  const habitService = createHabitService(database, { now });
  const activity = createEntryService(otherDatabase, { now });
  const template = await createStudyTemplate();
  const { habit } = await habitService.createHabit(participantA, {
    templateId: template.id,
    templateVersion: template.version,
    dailyTarget: 60,
    weekdays: [1, 2],
  });
  const sunday = await activity.createEntry(participantA, {
    habitId: habit.id,
    activityDate: "2026-11-15",
    amount: 20,
    requestKey: randomUUID(),
  });
  instant = new Date("2026-11-16T12:00:00+07:00");
  await activity.createEntry(participantA, {
    habitId: habit.id,
    activityDate: "2026-11-16",
    amount: 40,
    requestKey: randomUUID(),
  });
  instant = new Date("2026-11-17T23:59:59+07:00");
  const history = async () => {
    const result = await activity.getHistory(participantA, {
      habitId: habit.id,
    });
    return result.days;
  };

  await expect(
    habitService.reviseGoal(participantA, {
      habitId: habit.id,
      expectedVersion: habit.version,
      effectiveFrom: "2026-11-18",
      dailyTarget: 30,
      weekdays: [3, 7],
      requestKey: randomUUID(),
    })
  ).resolves.toEqual({ kind: "saved" });
  await expect(habitService.listHabits(participantA)).resolves.toMatchObject({
    items: [
      {
        goal: { dailyTarget: 60, weekdays: [1, 2] },
        pendingGoal: {
          effectiveFrom: "2026-11-18",
          dailyTarget: 30,
          weekdays: [3, 7],
        },
      },
    ],
  });
  expect(await history()).toMatchObject([
    {
      date: "2026-11-17",
      progress: { scheduled: true, dailyTarget: 60, dailyTotal: 0 },
    },
    {
      date: "2026-11-16",
      progress: { dailyTarget: 60, dailyTotal: 40, completed: false },
    },
    {
      date: "2026-11-15",
      progress: { scheduled: false, dailyTotal: 20, completed: false },
    },
  ]);
  await expect(activity.getToday(participantA)).resolves.toMatchObject({
    scheduled: [{ progress: { dailyTarget: 60 } }],
  });

  instant = new Date("2026-11-18T00:00:00+07:00");
  await expect(habitService.listHabits(participantA)).resolves.toMatchObject({
    items: [{ goal: { dailyTarget: 30, weekdays: [3, 7] }, pendingGoal: null }],
  });
  await expect(activity.getToday(participantA)).resolves.toMatchObject({
    scheduled: [{ progress: { dailyTarget: 30 } }],
  });
  await activity.updateEntry(participantA, {
    habitId: habit.id,
    entryId: sunday.entry.id,
    expectedVersion: sunday.entry.version,
    activityDate: "2026-11-16",
    amount: 20,
    requestKey: randomUUID(),
  });
  expect(await history()).toMatchObject([
    { date: "2026-11-18", progress: { dailyTarget: 30 } },
    { date: "2026-11-17", progress: { dailyTarget: 60 } },
    {
      date: "2026-11-16",
      progress: { dailyTarget: 60, dailyTotal: 60, completed: true },
    },
    {
      date: "2026-11-15",
      progress: { scheduled: false, dailyTotal: 0, completed: false },
    },
  ]);
});

test("AC-F07-2: concurrent edits conflict, same-day edits replace tomorrow's plan, and a waiting edit expires at midnight", async () => {
  let instant = new Date("2026-11-17T23:59:59+07:00");
  const now = () => instant;
  const writer = createHabitService(database, { now });
  const otherWriter = createHabitService(otherDatabase, { now });
  const template = await createStudyTemplate();
  const { habit } = await writer.createHabit(participantA, {
    templateId: template.id,
    templateVersion: template.version,
    dailyTarget: 60,
    weekdays: [2, 3],
  });
  const draft = {
    habitId: habit.id,
    expectedVersion: habit.version,
    effectiveFrom: "2026-11-18",
    dailyTarget: 35,
    weekdays: [3, 4],
    requestKey: randomUUID(),
  };
  const competing = { ...draft, dailyTarget: 80, requestKey: randomUUID() };
  const raced = await Promise.allSettled([
    writer.reviseGoal(participantA, draft),
    otherWriter.reviseGoal(participantA, competing),
  ]);
  expect(raced.filter((result) => result.status === "fulfilled")).toHaveLength(
    1
  );
  expect(raced.find((result) => result.status === "rejected")).toMatchObject({
    reason: {
      status: 409,
      message:
        "Your Habit settings changed. Reload the workspace before trying again.",
    },
  });
  const winning = raced[0]?.status === "fulfilled" ? draft : competing;
  const readHabit = async () => {
    const { items } = await otherWriter.listHabits(participantA);
    return items[0];
  };
  const pending = await readHabit();
  expect(pending).toMatchObject({
    version: habit.version + 1,
    goal: { dailyTarget: 60, weekdays: [2, 3] },
    pendingGoal: { dailyTarget: winning.dailyTarget, weekdays: [3, 4] },
  });

  const replacement = {
    ...draft,
    expectedVersion: habit.version + 1,
    dailyTarget: 30,
    weekdays: [5, 3],
    requestKey: randomUUID(),
  };
  await expect(writer.reviseGoal(participantA, replacement)).resolves.toEqual({
    kind: "saved",
  });
  await expect(
    otherWriter.reviseGoal(participantA, { ...replacement, weekdays: [3, 5] })
  ).resolves.toEqual({ kind: "replayed" });
  await expect(
    otherWriter.reviseGoal(participantA, { ...replacement, dailyTarget: 31 })
  ).rejects.toMatchObject({ status: 409 });
  expect(await readHabit()).toMatchObject({
    version: habit.version + 2,
    goal: { dailyTarget: 60 },
    pendingGoal: { dailyTarget: 30, weekdays: [3, 5] },
  });

  const blocker = await pool.connect();
  let waitingEdit: ReturnType<typeof writer.reviseGoal> | undefined;
  const late = {
    ...draft,
    expectedVersion: habit.version + 2,
    dailyTarget: 55,
    requestKey: randomUUID(),
  };
  try {
    const { rows: backends } = await blocker.query<{ pid: number }>(
      "SELECT pg_backend_pid() AS pid"
    );
    await blocker.query("BEGIN");
    await blocker.query(
      "SELECT id FROM goal_revision WHERE habit_id = $1 AND effective_from = $2 FOR UPDATE",
      [habit.id, late.effectiveFrom]
    );
    waitingEdit = otherWriter.reviseGoal(participantA, late);
    void waitingEdit.catch(() => {});
    await expect
      .poll(async () => {
        const { rows } = await pool.query<{ waiting: boolean }>(
          "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))) AS waiting",
          [backends[0]?.pid]
        );
        return rows[0]?.waiting;
      })
      .toBe(true);
    instant = new Date("2026-11-18T00:00:00+07:00");
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
  }
  await expect(waitingEdit).rejects.toMatchObject({
    status: 409,
    message:
      "The account date or goal settings changed. Reload the workspace to edit tomorrow’s settings.",
  });
  await expect(
    otherWriter.reviseGoal(participantA, replacement)
  ).resolves.toEqual({ kind: "replayed" });
  expect(await readHabit()).toMatchObject({
    version: habit.version + 2,
    goal: { effectiveFrom: "2026-11-18", dailyTarget: 30, weekdays: [3, 5] },
    pendingGoal: null,
  });
  await expect(
    writer.reviseGoal(participantA, { ...late, effectiveFrom: "2026-11-19" })
  ).resolves.toEqual({ kind: "saved" });
  expect(await readHabit()).toMatchObject({
    goal: { dailyTarget: 30 },
    pendingGoal: { dailyTarget: 55, effectiveFrom: "2026-11-19" },
  });
});

test("F07 reads the newly effective revision when a goal save commits across midnight", async () => {
  let instant = new Date("2026-11-17T23:59:59+07:00");
  const now = () => instant;
  const writer = createHabitService(database, { now });
  const reader = createEntryService(otherDatabase, { now });
  const template = await createStudyTemplate();
  const { habit } = await writer.createHabit(participantA, {
    templateId: template.id,
    templateVersion: template.version,
    dailyTarget: 60,
    weekdays: [2, 3],
  });
  const blocker = await pool.connect();
  let history: ReturnType<typeof reader.getHistory> | undefined;
  let save: ReturnType<typeof writer.reviseGoal> | undefined;
  try {
    const { rows: backends } = await blocker.query<{ pid: number }>(
      "SELECT pg_backend_pid() AS pid"
    );
    await blocker.query("BEGIN");
    // The receipt insert waits after the guarded Goal Revision write.
    await blocker.query("LOCK TABLE mutation_receipt IN SHARE MODE");
    save = writer.reviseGoal(participantA, {
      habitId: habit.id,
      expectedVersion: habit.version,
      effectiveFrom: "2026-11-18",
      dailyTarget: 30,
      weekdays: [3],
      requestKey: randomUUID(),
    });
    void save.catch(() => {});
    await expect
      .poll(async () => {
        const { rows } = await pool.query<{ waiting: boolean }>(
          "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))) AS waiting",
          [backends[0]?.pid]
        );
        return rows[0]?.waiting;
      })
      .toBe(true);
    history = reader.getHistory(participantA, { habitId: habit.id });
    void history.catch(() => {});
    await expect
      .poll(async () => {
        const { rows } = await pool.query<{ waiting: boolean }>(
          "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%for share%') AS waiting"
        );
        return rows[0]?.waiting;
      })
      .toBe(true);
    instant = new Date("2026-11-18T00:00:00+07:00");
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
  }
  await expect(save).resolves.toEqual({ kind: "saved" });
  await expect(history).resolves.toMatchObject({
    accountDate: "2026-11-18",
    days: [
      { date: "2026-11-18", progress: { dailyTarget: 30, scheduled: true } },
      { date: "2026-11-17", progress: { dailyTarget: 60, scheduled: true } },
    ],
  });
});

test("F07 validates goal bounds and restricts changes to the owner of a Habit tracking tomorrow", async () => {
  const service = createHabitService(database, {
    now: () => new Date("2026-11-17T12:00:00+07:00"),
  });
  const study = await createStudyTemplate();
  const counts = await createCountTemplate();
  const { habit } = await service.createHabit(participantA, {
    templateId: study.id,
    templateVersion: study.version,
    dailyTarget: 60,
    weekdays: [2],
  });
  const { habit: countHabit } = await service.createHabit(participantA, {
    templateId: counts.id,
    templateVersion: counts.version,
    dailyTarget: 20,
    weekdays: [2],
  });
  const draft = {
    habitId: habit.id,
    expectedVersion: habit.version,
    effectiveFrom: "2026-11-18",
    dailyTarget: 1440,
    weekdays: [3],
    requestKey: randomUUID(),
  };
  await Promise.all(
    [4, 1441].map(async (dailyTarget) => {
      await expect(
        service.reviseGoal(participantA, { ...draft, dailyTarget })
      ).rejects.toMatchObject({
        status: 400,
        fieldErrors: {
          dailyTarget:
            "Daily Target must be a whole number from 5 to 1,440 minutes.",
        },
      });
    })
  );
  await Promise.all(
    [17.5, 0, -1, 1_000_001].map(async (dailyTarget) => {
      await expect(
        service.reviseGoal(participantA, { ...draft, dailyTarget })
      ).rejects.toMatchObject({
        status: 400,
        fieldErrors: {
          dailyTarget: "Enter a valid whole-number Daily Target.",
        },
      });
    })
  );
  await Promise.all(
    [[], [3, 3], [8]].map(async (weekdays) => {
      await expect(
        service.reviseGoal(participantA, { ...draft, weekdays })
      ).rejects.toMatchObject({
        status: 400,
        fieldErrors: {
          weekdays: "Choose at least one weekday, with no duplicates.",
        },
      });
    })
  );
  await expect(
    service.reviseGoal(participantB, {
      ...draft,
      participantId: participantA.id,
    })
  ).rejects.toMatchObject({ status: 404 });
  await expect(service.reviseGoal(managerM, draft)).rejects.toMatchObject({
    status: 403,
  });
  await expect(
    service.reviseGoal(participantA, { ...draft, effectiveFrom: "2026-11-19" })
  ).rejects.toMatchObject({ status: 409 });
  await expect(service.reviseGoal(participantA, draft)).resolves.toEqual({
    kind: "saved",
  });

  const countDraft = {
    ...draft,
    habitId: countHabit.id,
    expectedVersion: countHabit.version,
    dailyTarget: 1_000_000,
    requestKey: randomUUID(),
  };
  await expect(
    service.reviseGoal(participantA, { ...countDraft, dailyTarget: 1_000_001 })
  ).rejects.toMatchObject({ status: 400 });
  await expect(service.reviseGoal(participantA, countDraft)).resolves.toEqual({
    kind: "saved",
  });

  await pool.query("UPDATE habit SET archived_from = $1 WHERE id = $2", [
    draft.effectiveFrom,
    habit.id,
  ]);
  await expect(
    service.reviseGoal(participantA, {
      ...draft,
      expectedVersion: habit.version + 1,
      requestKey: randomUUID(),
    })
  ).rejects.toMatchObject({
    status: 409,
    message:
      "Goal settings can only change for Habits that are active tomorrow.",
  });
  const { items } = await service.listHabits(participantA);
  expect(items.find((item) => item.id === habit.id)).toMatchObject({
    id: habit.id,
    goal: { effectiveFrom: "2026-11-17", dailyTarget: 60, weekdays: [2] },
    pendingGoal: null,
  });
});

beforeAll(async () => {
  await control.query(`CREATE DATABASE "${databaseName}"`);
  await migrate(pool);
  await provisionAccounts(database, config, accounts);
  participantA = await signInIdentity("a@example.test");
  participantB = await signInIdentity("b@example.test");
  managerM = await signInIdentity("m@example.test");
});

beforeEach(async () => {
  await pool.query("TRUNCATE activity_template, mutation_receipt CASCADE");
});

afterAll(async () => {
  await pool.end();
  await otherPool.end();
  await control.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
  await control.end();
});

test("AC-F04-1: multiple deliberate entries accumulate and show overachievement with fill capped at 100%", async () => {
  const template = await createStudyTemplate();
  const createdHabit = await habits.createHabit(participantA, {
    templateId: template.id,
    templateVersion: template.version,
    dailyTarget: 60,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
  });
  const initialToday = await otherEntries.getToday(participantA);
  const today = initialToday.accountDate;

  const first = await entries.createEntry(participantA, {
    habitId: createdHabit.habit.id,
    activityDate: today,
    amount: 25,
    requestKey: randomUUID(),
  });
  expect(first).toMatchObject({
    kind: "created",
    dailyTotal: 25,
    entry: { amount: 25, activityDate: today },
  });

  const second = await otherEntries.createEntry(participantA, {
    habitId: createdHabit.habit.id,
    activityDate: today,
    amount: 25,
    requestKey: randomUUID(),
  });
  expect(second).toMatchObject({
    kind: "created",
    dailyTotal: 50,
    entry: { amount: 25, activityDate: today },
  });
  expect(second.entry.id).not.toBe(first.entry.id);

  const midToday = await otherEntries.getToday(participantA);
  expect(midToday.scheduled).toHaveLength(1);
  expect(midToday.scheduled[0]?.progress).toEqual({
    scheduled: true,
    dailyTarget: 60,
    dailyTotal: 50,
    percentage: 83,
    visualFillPercent: 83,
    completed: false,
  });
  expect(midToday.scheduled[0]?.entries.map((entry) => entry.amount)).toEqual([
    25, 25,
  ]);

  const third = await entries.createEntry(participantA, {
    habitId: createdHabit.habit.id,
    activityDate: today,
    amount: 25,
    requestKey: randomUUID(),
  });
  expect(third).toMatchObject({ kind: "created", dailyTotal: 75 });

  const finalToday = await otherEntries.getToday(participantA);
  expect(finalToday.scheduled[0]?.progress).toEqual({
    scheduled: true,
    dailyTarget: 60,
    dailyTotal: 75,
    percentage: 125,
    visualFillPercent: 100,
    completed: true,
  });
  expect(finalToday.scheduled[0]?.entries).toHaveLength(3);
});

test("AC-F04-2: concurrent idempotent retry counts once, payload mismatch conflicts, and distinct keys create distinct entries", async () => {
  const template = await createStudyTemplate();
  const { habit } = await habits.createHabit(participantA, {
    templateId: template.id,
    templateVersion: template.version,
    dailyTarget: 60,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
  });
  const { accountDate: today } = await entries.getToday(participantA);
  const sharedKey = randomUUID();

  const [res1, res2] = await Promise.all([
    entries.createEntry(participantA, {
      habitId: habit.id,
      activityDate: today,
      amount: 25,
      requestKey: sharedKey,
    }),
    otherEntries.createEntry(participantA, {
      habitId: habit.id,
      activityDate: today,
      amount: 25,
      requestKey: sharedKey,
    }),
  ]);

  expect([res1.kind, res2.kind]).toEqual(
    expect.arrayContaining(["created", "replayed"])
  );
  expect(res1.entry.id).toBe(res2.entry.id);
  expect(res1.dailyTotal).toBe(25);
  expect(res2.dailyTotal).toBe(25);

  await expect(
    otherEntries.createEntry(participantA, {
      habitId: habit.id,
      activityDate: today,
      amount: 30,
      requestKey: sharedKey,
    })
  ).rejects.toMatchObject({ status: 409 });

  const deliberateSecond = await entries.createEntry(participantA, {
    habitId: habit.id,
    activityDate: today,
    amount: 25,
    requestKey: randomUUID(),
  });
  expect(deliberateSecond.kind).toBe("created");
  expect(deliberateSecond.entry.id).not.toBe(res1.entry.id);
  expect(deliberateSecond.dailyTotal).toBe(50);

  const list = await otherEntries.listEntries(participantA, habit.id);
  expect(list).toHaveLength(2);
});

test("AC-F04-2: receipt and entry persist atomically, and auth/ownership run before receipt lookup", async () => {
  const template = await createStudyTemplate();
  const habitA = await habits.createHabit(participantA, {
    templateId: template.id,
    templateVersion: template.version,
    dailyTarget: 60,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
  });
  const habitB = await habits.createHabit(participantB, {
    templateId: template.id,
    templateVersion: template.version,
    dailyTarget: 60,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
  });
  const { accountDate: todayA } = await entries.getToday(participantA);
  const { accountDate: todayB } = await entries.getToday(participantB);
  const key = "shared-key-name";

  const createdA = await entries.createEntry(participantA, {
    habitId: habitA.habit.id,
    activityDate: todayA,
    amount: 20,
    requestKey: key,
  });

  // Participant B using the exact same requestKey string on B's own Habit succeeds independently.
  const createdB = await entries.createEntry(participantB, {
    habitId: habitB.habit.id,
    activityDate: todayB,
    amount: 35,
    requestKey: key,
  });
  expect(createdB.entry.id).not.toBe(createdA.entry.id);

  // Participant A passing A's used requestKey against B's Habit fails ownership with 404 before receipt lookup.
  await expect(
    entries.createEntry(participantA, {
      habitId: habitB.habit.id,
      activityDate: todayB,
      amount: 20,
      requestKey: key,
    })
  ).rejects.toMatchObject({ status: 404 });

  // Participant B passing A's Habit ID gets 404 even with A's requestKey.
  await expect(
    entries.createEntry(participantB, {
      habitId: habitA.habit.id,
      activityDate: todayA,
      amount: 20,
      requestKey: key,
    })
  ).rejects.toMatchObject({ status: 404 });

  // A failure inserting the receipt rolls back the entry atomically.
  await pool.query(
    "CREATE FUNCTION reject_test_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Simulated receipt failure'; END; $$; CREATE TRIGGER reject_test_receipt BEFORE INSERT ON mutation_receipt FOR EACH ROW EXECUTE FUNCTION reject_test_receipt()"
  );
  try {
    await expect(
      entries.createEntry(participantA, {
        habitId: habitA.habit.id,
        activityDate: todayA,
        amount: 15,
        requestKey: randomUUID(),
      })
    ).rejects.toThrow();
  } finally {
    await pool.query(
      "DROP TRIGGER reject_test_receipt ON mutation_receipt; DROP FUNCTION reject_test_receipt()"
    );
  }

  expect(
    await otherEntries.listEntries(participantA, habitA.habit.id)
  ).toHaveLength(1);
});

test("AC-F04-3: account midnight, 7-day window, pre-start, post-archive, off-schedule, and DST/timezone independence", async () => {
  const template = await createStudyTemplate();
  const { habit: habitA } = await habits.createHabit(participantA, {
    templateId: template.id,
    templateVersion: template.version,
    dailyTarget: 60,
    // Monday through Friday only (Saturday=6, Sunday=7 unscheduled).
    weekdays: [1, 2, 3, 4, 5],
  });
  // Shift Habit A's startDate back to 2026-11-05 to test the full 7-day window around 2026-11-15 (Sunday).
  await pool.query(
    "UPDATE goal_revision SET effective_from = '2026-11-05' WHERE habit_id = $1",
    [habitA.id]
  );
  await pool.query("UPDATE habit SET start_date = '2026-11-05' WHERE id = $1", [
    habitA.id,
  ]);

  let fakeNow = new Date("2026-11-15T23:59:50+07:00");
  const clockedEntries = createEntryService(database, { now: () => fakeNow });

  // 2026-11-15 is a Sunday -> Habit A is unscheduled today, retains off-schedule activity without percentage/credit.
  const sundayToday = await clockedEntries.getToday(participantA);
  expect(sundayToday.accountDate).toBe("2026-11-15");
  expect(sundayToday.scheduled).toEqual([]);
  expect(sundayToday.unscheduled).toHaveLength(1);

  const offSchedule = await clockedEntries.createEntry(participantA, {
    habitId: habitA.id,
    activityDate: "2026-11-15",
    amount: 25,
    requestKey: randomUUID(),
  });
  expect(offSchedule.dailyTotal).toBe(25);
  const afterSundayEntry = await clockedEntries.getToday(participantA);
  expect(afterSundayEntry.unscheduled[0]?.progress).toEqual({
    scheduled: false,
    dailyTarget: null,
    dailyTotal: 25,
    percentage: null,
    visualFillPercent: null,
    completed: false,
  });

  // Window bounds on 2026-11-15: 2026-11-09 (today-6) allowed, 2026-11-08 (today-7) and 2026-11-16 (tomorrow) rejected.
  await expect(
    clockedEntries.createEntry(participantA, {
      habitId: habitA.id,
      activityDate: "2026-11-09",
      amount: 20,
      requestKey: randomUUID(),
    })
  ).resolves.toMatchObject({ kind: "created", dailyTotal: 20 });

  await expect(
    clockedEntries.createEntry(participantA, {
      habitId: habitA.id,
      activityDate: "2026-11-08",
      amount: 20,
      requestKey: randomUUID(),
    })
  ).rejects.toMatchObject({ status: 400 });

  await expect(
    clockedEntries.createEntry(participantA, {
      habitId: habitA.id,
      activityDate: "2026-11-16",
      amount: 20,
      requestKey: randomUUID(),
    })
  ).rejects.toMatchObject({ status: 400 });

  // Advance 20 seconds across Asia/Bangkok midnight to 2026-11-16 (Monday).
  fakeNow = new Date("2026-11-16T00:00:10+07:00");
  const mondayToday = await clockedEntries.getToday(participantA);
  expect(mondayToday.accountDate).toBe("2026-11-16");
  expect(mondayToday.scheduled).toHaveLength(1);
  expect(mondayToday.unscheduled).toEqual([]);

  // Now 2026-11-09 is today-7 and must be rejected; 2026-11-16 is writable.
  await expect(
    clockedEntries.createEntry(participantA, {
      habitId: habitA.id,
      activityDate: "2026-11-09",
      amount: 15,
      requestKey: randomUUID(),
    })
  ).rejects.toMatchObject({ status: 400 });
  await expect(
    clockedEntries.createEntry(participantA, {
      habitId: habitA.id,
      activityDate: "2026-11-16",
      amount: 30,
      requestKey: randomUUID(),
    })
  ).resolves.toMatchObject({ kind: "created", dailyTotal: 30 });

  // Pre-start and post-archive boundaries, plus caller timezone tampering ignored.
  await pool.query(
    "UPDATE habit SET start_date = '2026-11-13', archived_from = '2026-11-16' WHERE id = $1",
    [habitA.id]
  );
  await pool.query(
    "UPDATE goal_revision SET effective_from = '2026-11-13' WHERE habit_id = $1",
    [habitA.id]
  );

  // Pre-start (2026-11-12) rejected.
  await expect(
    clockedEntries.createEntry(
      { ...participantA, timezone: "Etc/GMT+12" },
      {
        habitId: habitA.id,
        activityDate: "2026-11-12",
        amount: 15,
        requestKey: randomUUID(),
        timezone: "Etc/GMT+12",
        accountDate: "2026-11-12",
      }
    )
  ).rejects.toMatchObject({ status: 400 });

  // Post-archive (2026-11-16 >= archived_from) rejected; 2026-11-14 (< archived_from) accepted.
  await expect(
    clockedEntries.createEntry(participantA, {
      habitId: habitA.id,
      activityDate: "2026-11-16",
      amount: 15,
      requestKey: randomUUID(),
    })
  ).rejects.toMatchObject({ status: 400 });
  await expect(
    clockedEntries.createEntry(participantA, {
      habitId: habitA.id,
      activityDate: "2026-11-14",
      amount: 15,
      requestKey: randomUUID(),
    })
  ).resolves.toMatchObject({ kind: "created", dailyTotal: 15 });

  // Alternate timezone + DST fall-back check for Participant B (America/Los_Angeles):
  // 2026-11-01T07:30:00Z is 2026-11-01 00:30 PDT; 2026-11-02T07:30:00Z is 2026-11-01 23:30 PST (same calendar date!).
  fakeNow = new Date("2026-11-01T07:30:00Z");
  const { habit: habitB } = await habits.createHabit(participantB, {
    templateId: template.id,
    templateVersion: template.version,
    dailyTarget: 60,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
  });
  await pool.query(
    "UPDATE goal_revision SET effective_from = '2026-11-01' WHERE habit_id = $1",
    [habitB.id]
  );
  await pool.query("UPDATE habit SET start_date = '2026-11-01' WHERE id = $1", [
    habitB.id,
  ]);
  const beforeUtcMidnight = await clockedEntries.getToday(participantB);
  expect(beforeUtcMidnight.accountDate).toBe("2026-11-01");
  fakeNow = new Date("2026-11-02T07:30:00Z");
  const afterUtcMidnight = await clockedEntries.getToday(participantB);
  expect(afterUtcMidnight.accountDate).toBe("2026-11-01");
  // No partial receipts were stored for rejected date-window writes.
  const receiptCount = await pool.query<{ count: string }>(
    "SELECT count(*) FROM mutation_receipt WHERE actor_id = $1",
    [participantA.id]
  );
  expect(Number(receiptCount.rows[0]?.count)).toBe(4);
});

const createHistoryHabit = async () => {
  const template = await createCountTemplate();
  const { habit } = await habits.createHabit(participantA, {
    templateId: template.id,
    templateVersion: template.version,
    dailyTarget: 60,
    weekdays: [1],
  });
  await pool.query("UPDATE habit SET start_date = '2026-10-01' WHERE id = $1", [
    habit.id,
  ]);
  await pool.query(
    "UPDATE goal_revision SET effective_from = '2026-10-01' WHERE habit_id = $1",
    [habit.id]
  );
  return habit;
};

test("AC-F06-1: history shows dated scheduled and off-schedule amounts, with older entries read-only", async () => {
  const habit = await createHistoryHabit();
  let now = new Date("2026-11-09T12:00:00+07:00");
  const clocked = createEntryService(database, { now: () => now });
  const log = async (activityDate: string, amount: number) =>
    await clocked.createEntry(participantA, {
      habitId: habit.id,
      activityDate,
      amount,
      requestKey: randomUUID(),
    });

  await log("2026-11-09", 60);
  now = new Date("2026-11-16T12:00:00+07:00");
  await pool.query(
    "INSERT INTO goal_revision (id, habit_id, effective_from, daily_target, weekday_mask) VALUES ($1, $2, '2026-11-16', 65, 1)",
    [randomUUID(), habit.id]
  );
  await log("2026-11-15", 25);
  await log("2026-11-16", 65);

  const history = await clocked.getHistory(participantA, { habitId: habit.id });
  expect(history).toMatchObject({
    accountDate: "2026-11-16",
    timezone: "Asia/Bangkok",
    writableMinDate: "2026-11-10",
    writableMaxDate: "2026-11-16",
  });
  expect(history.days[0]).toMatchObject({
    date: "2026-11-16",
    progress: {
      scheduled: true,
      completed: true,
      dailyTotal: 65,
      dailyTarget: 65,
    },
    entries: [{ amount: 65 }],
  });
  expect(history.days[1]).toMatchObject({
    date: "2026-11-15",
    progress: { scheduled: false, percentage: null, dailyTotal: 25 },
    entries: [{ amount: 25 }],
  });
  expect(history.days.at(-1)).toMatchObject({
    date: "2026-11-09",
    progress: {
      scheduled: true,
      completed: true,
      dailyTotal: 60,
      dailyTarget: 60,
    },
    entries: [{ amount: 60 }],
  });
  await expect(
    clocked.getHistory(participantB, { habitId: habit.id })
  ).rejects.toMatchObject({
    status: 404,
  });
});

const historyMondayNoon = () => new Date("2026-11-16T12:00:00+07:00");

test("AC-F11-1/3: an owned report reflects persisted corrections and keeps measurements per Habit", async () => {
  let instant = new Date("2026-11-09T12:00:00+07:00");
  const now = () => instant;
  const organizer = createHabitService(database, { now });
  const activity = createEntryService(database, { now });
  const reader = createEntryService(otherDatabase, { now });
  const study = await createStudyTemplate();
  const counts = await createCountTemplate();
  const { habit: studyHabit } = await organizer.createHabit(participantA, {
    templateId: study.id,
    templateVersion: study.version,
    dailyTarget: 40,
    weekdays: [1, 2, 3, 4, 5],
  });
  const { habit: countHabit } = await organizer.createHabit(participantA, {
    templateId: counts.id,
    templateVersion: counts.version,
    dailyTarget: 100,
    weekdays: [7],
  });
  const log = async (habitId: string, activityDate: string, amount: number) =>
    await activity.createEntry(participantA, {
      habitId,
      activityDate,
      amount,
      requestKey: randomUUID(),
    });

  await log(studyHabit.id, "2026-11-09", 40);
  instant = new Date("2026-11-15T17:00:00Z");
  await log(studyHabit.id, "2026-11-10", 20);
  await log(studyHabit.id, "2026-11-10", 20);
  await log(studyHabit.id, "2026-11-11", 15);
  const { entry } = await log(studyHabit.id, "2026-11-12", 45);
  await log(studyHabit.id, "2026-11-15", 30);
  await log(studyHabit.id, "2026-11-16", 42);
  await log(countHabit.id, "2026-11-15", 900);

  const query = { habitId: studyHabit.id, windowDays: 7 };
  await expect(reader.getReport(participantA, query)).resolves.toMatchObject({
    accountDate: "2026-11-16",
    timezone: "Asia/Bangkok",
    habit: {
      id: studyHabit.id,
      template: { unit: "minutes" },
      goal: { dailyTarget: 40, weekdays: [1, 2, 3, 4, 5] },
    },
    window: {
      activityTotal: 170,
      scheduledDates: 5,
      completedDates: 3,
      completionRate: 0.6,
    },
  });
  await expect(
    reader.getReport(participantA, { habitId: countHabit.id, windowDays: 30 })
  ).resolves.toMatchObject({
    habit: {
      id: countHabit.id,
      template: { unit: "counts" },
      goal: { dailyTarget: 100, weekdays: [7] },
    },
    window: { activityTotal: 900, scheduledDates: 1, completedDates: 1 },
  });

  await activity.updateEntry(participantA, {
    habitId: studyHabit.id,
    entryId: entry.id,
    expectedVersion: entry.version,
    activityDate: "2026-11-16",
    amount: 45,
    requestKey: randomUUID(),
  });
  const report = await reader.getReport(participantA, query);
  const history = await reader.getHistory(participantA, {
    habitId: studyHabit.id,
  });
  expect(report.window).toMatchObject({
    activityTotal: 125,
    scheduledDates: 5,
    completedDates: 2,
    completionRate: 0.4,
  });
  expect(report.streaks).toEqual(history.streaks);
  expect(
    report.window.days.find(({ date }) => date === "2026-11-12")?.progress
  ).toEqual(history.days.find(({ date }) => date === "2026-11-12")?.progress);
  expect(history.days[0]?.progress.dailyTotal).toBe(87);

  await expect(reader.getReport(participantB, query)).rejects.toMatchObject({
    status: 404,
  });
  await expect(reader.getReport(managerM, query)).rejects.toMatchObject({
    status: 403,
  });
  await expect(
    reader.getReport(participantA, { ...query, windowDays: 8 })
  ).rejects.toMatchObject({ status: 400 });
});

test("AC-F09-2/3: Habit History derives Streaks across account midnight, Goal Revisions, and eligible corrections", async () => {
  let instant = new Date("2026-11-13T12:00:00+07:00");
  const now = () => instant;
  const organizer = createHabitService(database, { now });
  const activity = createEntryService(database, { now });
  const observer = createEntryService(otherDatabase, { now });
  const template = await createCountTemplate();
  const draft = {
    templateId: template.id,
    templateVersion: template.version,
    dailyTarget: 60,
    weekdays: [1, 2, 3, 4, 5],
  };
  const { habit } = await organizer.createHabit(participantA, draft);
  const log = async (activityDate: string, amount: number) =>
    await activity.createEntry(participantA, {
      habitId: habit.id,
      activityDate,
      amount,
      requestKey: randomUUID(),
    });
  const history = async (before?: string) =>
    await observer.getHistory(participantA, { habitId: habit.id, before });

  await log("2026-11-13", 30);
  await log("2026-11-13", 30);
  instant = new Date("2026-11-16T23:59:59+07:00");
  await log("2026-11-14", 90);
  const { entry } = await log("2026-11-16", 40);
  await organizer.reviseGoal(participantA, {
    habitId: habit.id,
    expectedVersion: habit.version,
    effectiveFrom: "2026-11-17",
    dailyTarget: 75,
    weekdays: [3],
    requestKey: randomUUID(),
  });
  expect(await history()).toMatchObject({
    accountDate: "2026-11-16",
    streaks: { current: 1, longest: 1 },
  });

  instant = new Date("2026-11-17T00:00:00+07:00");
  expect(await history()).toMatchObject({
    accountDate: "2026-11-17",
    streaks: { current: 0, longest: 1 },
  });
  await activity.updateEntry(participantA, {
    habitId: habit.id,
    entryId: entry.id,
    expectedVersion: entry.version,
    activityDate: entry.activityDate,
    amount: 60,
    requestKey: randomUUID(),
  });
  expect(await history("2026-11-16")).toMatchObject({
    streaks: { current: 2, longest: 2 },
  });

  instant = new Date("2026-11-18T12:00:00+07:00");
  await log("2026-11-18", 75);
  expect(await history()).toMatchObject({
    streaks: { current: 3, longest: 3 },
  });
  await activity.deleteEntry(participantA, {
    habitId: habit.id,
    entryId: entry.id,
    expectedVersion: entry.version + 1,
    requestKey: randomUUID(),
  });
  expect(await history()).toMatchObject({
    streaks: { current: 1, longest: 1 },
  });
});

test("History pages keep entries from the same date together and reach older records", async () => {
  const { id: habitId } = await createHistoryHabit();
  const clocked = createEntryService(database, { now: historyMondayNoon });
  await pool.query(
    `INSERT INTO activity_entry (id, habit_id, activity_date, amount)
     SELECT gen_random_uuid()::text, $1, day::date, 15
     FROM generate_series(date '2026-10-17', date '2026-11-16', interval '1 day') AS day
     UNION ALL SELECT gen_random_uuid()::text, $1, date '2026-10-18', 20`,
    [habitId]
  );
  const latest = await clocked.getHistory(participantA, { habitId });
  expect(latest.days).toHaveLength(30);
  expect(latest.nextBefore).toBe("2026-10-18");
  expect(latest.days.at(-1)).toMatchObject({
    date: "2026-10-18",
    progress: { dailyTotal: 35 },
  });

  const older = await clocked.getHistory(participantA, {
    habitId,
    before: latest.nextBefore,
  });
  expect(older.nextBefore).toBeNull();
  expect(older.days).toMatchObject([
    { date: "2026-10-17", entries: [{ amount: 15 }] },
  ]);
});

test("AC-F06-1/4: corrections recalculate completion and move amounts atomically", async () => {
  const habit = await createHistoryHabit();
  const clocked = createEntryService(database, { now: historyMondayNoon });
  const observer = createEntryService(otherDatabase, {
    now: historyMondayNoon,
  });
  const log = async (activityDate: string, amount: number) =>
    await clocked.createEntry(participantA, {
      habitId: habit.id,
      activityDate,
      amount,
      requestKey: randomUUID(),
    });
  const { entry } = await log("2026-11-16", 40);
  await log("2026-11-16", 30);
  await log("2026-11-15", 999_970);
  const edit = async (
    expectedVersion: number,
    activityDate: string,
    amount: number
  ) =>
    await clocked.updateEntry(participantA, {
      habitId: habit.id,
      entryId: entry.id,
      expectedVersion,
      activityDate,
      amount,
      requestKey: randomUUID(),
    });
  const totals = async () => {
    const { days } = await observer.getHistory(participantA, {
      habitId: habit.id,
    });
    return days.slice(0, 2).map(({ progress: { dailyTotal, completed } }) => ({
      dailyTotal,
      completed,
    }));
  };

  expect(await totals()).toEqual([
    { dailyTotal: 70, completed: true },
    { dailyTotal: 999_970, completed: false },
  ]);
  await edit(1, "2026-11-16", 20);
  const today = await observer.getToday(participantA);
  expect(today.scheduled[0]?.progress).toMatchObject({
    dailyTotal: 50,
    completed: false,
  });
  await edit(2, "2026-11-16", 40);
  await expect(edit(3, "2026-11-15", 40)).rejects.toMatchObject({
    status: 409,
  });
  expect(await totals()).toEqual([
    { dailyTotal: 70, completed: true },
    { dailyTotal: 999_970, completed: false },
  ]);
  await edit(3, "2026-11-15", 30);
  expect(await totals()).toEqual([
    { dailyTotal: 30, completed: false },
    { dailyTotal: 1_000_000, completed: false },
  ]);
  expect(
    await observer.listEntries(participantA, habit.id, "2026-11-15")
  ).toContainEqual(
    expect.objectContaining({ id: entry.id, amount: 30, version: 4 })
  );
});

test("AC-F06-2: account midnight closes both sides of a move and older entries remain intact", async () => {
  const habit = await createHistoryHabit();
  let now = new Date("2026-11-16T23:59:50+07:00");
  const clocked = createEntryService(database, { now: () => now });
  const log = async (activityDate: string) => {
    const { entry } = await clocked.createEntry(participantA, {
      habitId: habit.id,
      activityDate,
      amount: 20,
      requestKey: randomUUID(),
    });
    return {
      habitId: habit.id,
      entryId: entry.id,
      expectedVersion: entry.version,
      requestKey: randomUUID(),
    };
  };
  const edge = await log("2026-11-10");
  const inside = await log("2026-11-15");
  const correction = { ...edge, activityDate: "2026-11-10", amount: 25 };
  await expect(clocked.updateEntry(participantA, correction)).resolves.toEqual({
    kind: "applied",
  });

  now = new Date("2026-11-17T00:00:10+07:00");
  const nextDay = await clocked.getHistory(participantA, { habitId: habit.id });
  expect(nextDay).toMatchObject({
    accountDate: "2026-11-17",
    writableMinDate: "2026-11-11",
  });
  await expect(clocked.updateEntry(participantA, correction)).resolves.toEqual({
    kind: "replayed",
  });
  const oldTarget = { ...edge, expectedVersion: 2, requestKey: randomUUID() };
  await expect(
    clocked.updateEntry(participantA, {
      ...oldTarget,
      activityDate: "2026-11-16",
      amount: 30,
    })
  ).rejects.toMatchObject({ status: 400 });
  await expect(
    clocked.deleteEntry(participantA, oldTarget)
  ).rejects.toMatchObject({ status: 400 });
  await expect(
    clocked.updateEntry(participantA, {
      ...inside,
      activityDate: "2026-11-10",
      amount: 30,
    })
  ).rejects.toMatchObject({ status: 400 });
  expect(await clocked.listEntries(participantA, habit.id)).toMatchObject([
    { activityDate: "2026-11-10", amount: 25, version: 2 },
    { activityDate: "2026-11-15", amount: 20, version: 1 },
  ]);

  await pool.query(
    "UPDATE habit SET archived_from = '2026-11-17' WHERE id = $1",
    [habit.id]
  );
  await expect(
    clocked.updateEntry(participantA, {
      ...inside,
      activityDate: "2026-11-17",
      amount: 30,
    })
  ).rejects.toMatchObject({
    status: 400,
    message:
      "Entries cannot be recorded on or after this Habit’s archive date (2026-11-17).",
  });
  await expect(clocked.deleteEntry(participantA, inside)).resolves.toEqual({
    kind: "applied",
  });
  const archived = await clocked.getHistory(participantA, {
    habitId: habit.id,
  });
  expect(archived.writableMaxDate).toBe("2026-11-16");
});

test("AC-F06-3: ownership and versions guard corrections, and retained receipts prevent resurrection", async () => {
  const habit = await createHistoryHabit();
  const clocked = createEntryService(database, { now: historyMondayNoon });
  const otherTab = createEntryService(otherDatabase, {
    now: historyMondayNoon,
  });
  const original = {
    habitId: habit.id,
    activityDate: "2026-11-16",
    amount: 60,
    requestKey: randomUUID(),
  };
  const { entry } = await clocked.createEntry(participantA, original);
  const target = {
    habitId: habit.id,
    entryId: entry.id,
    expectedVersion: entry.version,
    requestKey: randomUUID(),
  };
  const edit = { ...target, activityDate: "2026-11-15", amount: 25 };
  await expect(clocked.updateEntry(participantA, edit)).resolves.toEqual({
    kind: "applied",
  });
  await expect(otherTab.updateEntry(participantA, edit)).resolves.toEqual({
    kind: "replayed",
  });
  await expect(otherTab.updateEntry(participantB, edit)).rejects.toMatchObject({
    status: 404,
  });
  await expect(
    otherTab.updateEntry(participantA, {
      ...edit,
      amount: 20,
      requestKey: randomUUID(),
    })
  ).rejects.toMatchObject({
    status: 409,
    message: "This entry changed. Refresh history before trying again.",
  });
  await expect(
    otherTab.deleteEntry(participantA, { ...target, requestKey: randomUUID() })
  ).rejects.toMatchObject({ status: 409 });
  await expect(
    otherTab.createEntry(participantA, original)
  ).resolves.toMatchObject({
    kind: "replayed",
    entry: { id: entry.id, activityDate: "2026-11-15", amount: 25, version: 2 },
    dailyTotal: 25,
  });

  const deletion = { ...target, expectedVersion: 2, requestKey: randomUUID() };
  const replies = await Promise.all([
    clocked.deleteEntry(participantA, deletion),
    otherTab.deleteEntry(participantA, deletion),
  ]);
  expect(replies).toEqual(
    expect.arrayContaining([{ kind: "applied" }, { kind: "replayed" }])
  );
  await expect(
    otherTab.deleteEntry(participantB, deletion)
  ).rejects.toMatchObject({ status: 404 });
  await expect(otherTab.deleteEntry(managerM, deletion)).rejects.toMatchObject({
    status: 403,
  });
  await expect(
    otherTab.createEntry(participantA, original)
  ).rejects.toMatchObject({
    status: 409,
    message: "This entry was previously recorded and subsequently removed.",
  });
  await expect(otherTab.updateEntry(participantA, edit)).rejects.toMatchObject({
    status: 409,
    message: "This change was saved before the entry was deleted.",
  });
  expect(await clocked.listEntries(participantA, habit.id)).toEqual([]);
});

test("Concurrent edits from the same version apply exactly one correction", async () => {
  const { id: habitId } = await createHistoryHabit();
  const firstTab = createEntryService(database, { now: historyMondayNoon });
  const secondTab = createEntryService(otherDatabase, {
    now: historyMondayNoon,
  });
  const activityDate = "2026-11-16";
  const { entry } = await firstTab.createEntry(participantA, {
    habitId,
    activityDate,
    amount: 60,
    requestKey: randomUUID(),
  });
  const target = {
    habitId,
    entryId: entry.id,
    expectedVersion: entry.version,
    activityDate,
  };
  const firstEdit = { ...target, amount: 25, requestKey: randomUUID() };
  const secondEdit = { ...target, amount: 80, requestKey: randomUUID() };

  const [first, second] = await Promise.allSettled([
    firstTab.updateEntry(participantA, firstEdit),
    secondTab.updateEntry(participantA, secondEdit),
  ]);
  const firstWon = first.status === "fulfilled";
  const winner = firstWon ? firstEdit : secondEdit;
  expect(firstWon ? first : second).toMatchObject({
    status: "fulfilled",
    value: { kind: "applied" },
  });
  expect(firstWon ? second : first).toMatchObject({
    status: "rejected",
    reason: {
      status: 409,
      message: "This entry changed. Refresh history before trying again.",
    },
  });

  expect(await secondTab.listEntries(participantA, habitId)).toMatchObject([
    { id: entry.id, activityDate, amount: winner.amount, version: 2 },
  ]);
  const { days } = await secondTab.getHistory(participantA, { habitId });
  expect(days[0]).toMatchObject({
    date: activityDate,
    progress: { dailyTotal: winner.amount },
  });
  const receipts = await pool.query<{ request_key: string }>(
    "SELECT request_key FROM mutation_receipt WHERE actor_id = $1 AND request_key IN ($2, $3)",
    [participantA.id, firstEdit.requestKey, secondEdit.requestKey]
  );
  expect(receipts.rows).toEqual([{ request_key: winner.requestKey }]);
});

test("A date move racing a create cannot exceed the destination’s daily ceiling", async () => {
  const { id: habitId } = await createHistoryHabit();
  const firstTab = createEntryService(database, { now: historyMondayNoon });
  const secondTab = createEntryService(otherDatabase, {
    now: historyMondayNoon,
  });
  const source = "2026-11-16";
  const destination = "2026-11-15";
  const { entry } = await firstTab.createEntry(participantA, {
    habitId,
    activityDate: source,
    amount: 20,
    requestKey: randomUUID(),
  });
  await firstTab.createEntry(participantA, {
    habitId,
    activityDate: destination,
    amount: 999_980,
    requestKey: randomUUID(),
  });
  const create = {
    habitId,
    activityDate: destination,
    amount: 20,
    requestKey: randomUUID(),
  };
  const move = {
    ...create,
    entryId: entry.id,
    expectedVersion: entry.version,
    requestKey: randomUUID(),
  };

  const [moved, created] = await Promise.allSettled([
    firstTab.updateEntry(participantA, move),
    secondTab.createEntry(participantA, create),
  ]);
  const moveWon = moved.status === "fulfilled";
  expect(moveWon ? moved : created).toMatchObject({
    status: "fulfilled",
    value: { kind: moveWon ? "applied" : "created" },
  });
  expect(moveWon ? created : moved).toMatchObject({
    status: "rejected",
    reason: {
      status: 409,
      message: "Daily total cannot exceed 1,000,000 counts.",
    },
  });

  const { days } = await secondTab.getHistory(participantA, { habitId });
  expect(days.slice(0, 2)).toMatchObject([
    { date: source, progress: { dailyTotal: moveWon ? 0 : 20 } },
    { date: destination, progress: { dailyTotal: 1_000_000 } },
  ]);
  const saved = await secondTab.listEntries(participantA, habitId);
  expect(saved).toHaveLength(moveWon ? 2 : 3);
  expect(saved.find((candidate) => candidate.id === entry.id)).toMatchObject({
    activityDate: moveWon ? destination : source,
    amount: 20,
    version: moveWon ? 2 : 1,
  });
  const receipts = await pool.query<{ request_key: string }>(
    "SELECT request_key FROM mutation_receipt WHERE actor_id = $1 AND request_key IN ($2, $3)",
    [participantA.id, move.requestKey, create.requestKey]
  );
  expect(receipts.rows).toEqual([
    { request_key: moveWon ? move.requestKey : create.requestKey },
  ]);
});

test("AC-F04-4: concurrent ceiling writes cannot exceed 1,440 minutes or 1,000,000 counts, and rejected writes leave no receipt", async () => {
  const study = await createStudyTemplate();
  const { habit: minuteHabit } = await habits.createHabit(participantA, {
    templateId: study.id,
    templateVersion: study.version,
    dailyTarget: 60,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
  });
  const { accountDate: today } = await entries.getToday(participantA);

  // Build up to 1,430 minutes (31 * 45 + 35 = 1,430).
  const setupPromises = Array.from(
    { length: 31 },
    async (_, index) =>
      await entries.createEntry(participantA, {
        habitId: minuteHabit.id,
        activityDate: today,
        amount: 45,
        requestKey: `seed-${index}`,
      })
  );
  await Promise.all(setupPromises);
  await entries.createEntry(participantA, {
    habitId: minuteHabit.id,
    activityDate: today,
    amount: 35,
    requestKey: "seed-31",
  });

  const keyOne = randomUUID();
  const keyTwo = randomUUID();
  const results = await Promise.allSettled([
    entries.createEntry(participantA, {
      habitId: minuteHabit.id,
      activityDate: today,
      amount: 10,
      requestKey: keyOne,
    }),
    otherEntries.createEntry(participantA, {
      habitId: minuteHabit.id,
      activityDate: today,
      amount: 10,
      requestKey: keyTwo,
    }),
  ]);

  const fulfilled = results.filter((result) => result.status === "fulfilled");
  const rejected = results.filter((result) => result.status === "rejected");
  expect(fulfilled).toHaveLength(1);
  expect(rejected).toHaveLength(1);
  expect(fulfilled[0]?.value.dailyTotal).toBe(1440);
  expect(rejected[0]?.reason).toMatchObject({ status: 409 });

  const todayAfterRace = await otherEntries.getToday(participantA);
  expect(todayAfterRace.scheduled[0]?.progress.dailyTotal).toBe(1440);

  // Rejected race contender left no receipt.
  const receipts = await pool.query<{ count: string }>(
    "SELECT count(*) FROM mutation_receipt WHERE actor_id = $1 AND request_key IN ($2, $3)",
    [participantA.id, keyOne, keyTwo]
  );
  expect(Number(receipts.rows[0]?.count)).toBe(1);

  // Invalid inputs (0, negative, fractional, below min, above max) leave no entry or receipt.
  for (const invalidAmount of [0, -5, 4, 46, 10.5]) {
    const invalidKey = randomUUID();
    // eslint-disable-next-line no-await-in-loop -- Assert per-case receipt absence sequentially.
    await expect(
      entries.createEntry(participantA, {
        habitId: minuteHabit.id,
        activityDate: today,
        amount: invalidAmount,
        requestKey: invalidKey,
      })
    ).rejects.toMatchObject({ status: 400 });
    // eslint-disable-next-line no-await-in-loop -- Assert per-case receipt absence sequentially.
    const check = await pool.query<{ count: string }>(
      "SELECT count(*) FROM mutation_receipt WHERE request_key = $1",
      [invalidKey]
    );
    expect(Number(check.rows[0]?.count)).toBe(0);
  }

  // Counts ceiling: 1,000,000 inclusive succeeds, +1 conflicts without leaving a receipt.
  const countTemplate = await createCountTemplate();
  const { habit: countHabit } = await habits.createHabit(participantB, {
    templateId: countTemplate.id,
    templateVersion: countTemplate.version,
    dailyTarget: 100,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
  });
  const { accountDate: todayB } = await entries.getToday(participantB);
  await expect(
    entries.createEntry(participantB, {
      habitId: countHabit.id,
      activityDate: todayB,
      amount: 1_000_000,
      requestKey: randomUUID(),
    })
  ).resolves.toMatchObject({ kind: "created", dailyTotal: 1_000_000 });

  const overflowKey = randomUUID();
  await expect(
    entries.createEntry(participantB, {
      habitId: countHabit.id,
      activityDate: todayB,
      amount: 1,
      requestKey: overflowKey,
    })
  ).rejects.toMatchObject({ status: 409 });
  const overflowReceipt = await pool.query<{ count: string }>(
    "SELECT count(*) FROM mutation_receipt WHERE request_key = $1",
    [overflowKey]
  );
  expect(Number(overflowReceipt.rows[0]?.count)).toBe(0);

  // Direct SQL trigger prevents violating ceiling or bounds even outside the app service.
  await expect(
    pool.query(
      "INSERT INTO activity_entry (id, habit_id, activity_date, amount) VALUES ($1, $2, $3, $4)",
      [randomUUID(), minuteHabit.id, today, 5]
    )
  ).rejects.toMatchObject({ code: "23514" });
});

test("Program Managers cannot read Today or record Activity Entries", async () => {
  const template = await createStudyTemplate();
  const { habit } = await habits.createHabit(participantA, {
    templateId: template.id,
    templateVersion: template.version,
    dailyTarget: 60,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
  });
  const { accountDate: today } = await entries.getToday(participantA);

  await expect(entries.getToday(managerM)).rejects.toMatchObject({
    status: 403,
  });
  await expect(
    entries.createEntry(managerM, {
      habitId: habit.id,
      activityDate: today,
      amount: 25,
      requestKey: randomUUID(),
    })
  ).rejects.toMatchObject({ status: 403 });
  await expect(entries.listEntries(managerM, habit.id)).rejects.toMatchObject({
    status: 403,
  });
});

const serverFunctionPatterns = {
  getTrackingWorkspace:
    /\bgetTrackingWorkspace\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  reviseGoal: /\breviseGoal\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  archiveHabit: /\barchiveHabit\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  createTemplate:
    /\bcreateTemplate\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  createHabit: /\bcreateHabit\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  getToday: /\bgetToday\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  createEntry: /\bcreateEntry\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  getHistory: /\bgetHistory\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  updateEntry: /\bupdateEntry\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  deleteEntry: /\bdeleteEntry\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
};

const entryServerClient = async (origin: string) => {
  const module = await fetch(`${origin}/src/server/functions.ts`);
  if (!module.ok) {
    throw new Error("Could not load compiled server functions.");
  }
  const source = await module.text();
  return async (
    name: keyof typeof serverFunctionPatterns,
    options: {
      method: "GET" | "POST";
      data?: unknown;
      cookie?: string;
      headers?: Record<string, string>;
    }
  ) => {
    const id = serverFunctionPatterns[name].exec(source)?.groups?.id;
    if (id === undefined || id.length === 0) {
      throw new Error(`Missing compiled server function: ${name}`);
    }
    const url = new URL(`/_serverFn/${id}`, origin);
    const headers: Record<string, string> = {
      cookie: options.cookie ?? "",
      "x-tsr-serverFn": "true",
      accept: "application/json",
      ...options.headers,
    };
    let body: string | undefined;
    if (options.method === "GET") {
      if (options.data !== undefined) {
        url.searchParams.set(
          "payload",
          JSON.stringify(await toJSONAsync({ data: options.data }))
        );
      }
    } else {
      headers["content-type"] = "application/json";
      headers.origin ??= origin;
      body = JSON.stringify(
        await toJSONAsync(
          options.data === undefined ? {} : { data: options.data }
        )
      );
    }
    const response = await fetch(url, {
      method: options.method,
      headers,
      body,
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      const serialized: unknown = JSON.parse(text);
      // eslint-disable-next-line typescript/no-unsafe-type-assertion -- The running TanStack server emits Seroval nodes.
      parsed = fromCrossJSON(serialized as SerovalNode, {
        refs: new Map(),
        plugins: defaultSerovalDeserializerPlugins,
      });
    } catch {
      // Plain error text responses stay strings.
    }
    return { status: response.status, body: parsed };
  };
};

test(
  "TanStack Start enforces private tracking authorization, idempotency, conflict serialization, and reload persistence over HTTP",
  { timeout: 30_000 },
  async () => {
    const port = await new Promise<number>((resolve, reject) => {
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
    const origin = `http://127.0.0.1:${port}`;
    const child = spawn(
      "vp",
      ["dev", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
      {
        detached: true,
        env: {
          ...process.env,
          NODE_ENV: "development",
          DATABASE_URL: isolatedURL.toString(),
          BETTER_AUTH_URL: origin,
          BETTER_AUTH_SECRET: config.secret,
          NO_COLOR: "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    let logs = "";
    const stopped = new Promise<void>((resolve) => {
      child.on("close", () => {
        resolve();
      });
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error("TanStack test server did not start."));
        }, 20_000);
        child.on("error", () => {
          clearTimeout(timeout);
          reject(new Error("TanStack test server failed."));
        });
        child.on("exit", () => {
          clearTimeout(timeout);
          reject(new Error("TanStack test server exited."));
        });
        const read = (chunk: Buffer) => {
          logs += chunk.toString();
          if (logs.includes(origin)) {
            clearTimeout(timeout);
            resolve();
          }
        };
        child.stdout.on("data", read);
        child.stderr.on("data", read);
      });

      const callServerFn = await entryServerClient(origin);

      expect(await callServerFn("getToday", { method: "GET" })).toMatchObject({
        status: 401,
      });
      expect(
        await callServerFn("createEntry", {
          method: "POST",
          data: {
            habitId: "any",
            activityDate: "2026-11-15",
            amount: 25,
            requestKey: "k1",
          },
        })
      ).toMatchObject({ status: 401 });

      const signIn = async (email: string) => {
        const login = await fetch(`${origin}/api/auth/sign-in/email`, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
        expect(login.status).toBe(200);
        return cookieFrom(login);
      };

      const participantCookie = await signIn("a@example.test");
      const otherCookie = await signIn("b@example.test");
      const managerCookie = await signIn("m@example.test");

      const createdTemplate = await callServerFn("createTemplate", {
        method: "POST",
        cookie: managerCookie,
        data: {
          name: "Focused Study HTTP",
          description: "Quiet study",
          unit: "minutes",
          entryMinimum: 5,
          entryMaximum: 45,
        },
      });
      expect(createdTemplate).toMatchObject({
        status: 200,
        body: { result: { version: 1 } },
      });
      const templateId = readStringAt(createdTemplate.body, ["result", "id"]);

      const createdHabit = await callServerFn("createHabit", {
        method: "POST",
        cookie: participantCookie,
        data: {
          templateId,
          templateVersion: 1,
          dailyTarget: 60,
          weekdays: [1, 2, 3, 4, 5, 6, 7],
        },
      });
      const habitId = readStringAt(createdHabit.body, [
        "result",
        "habit",
        "id",
      ]);

      const todayResp = await callServerFn("getToday", {
        method: "GET",
        cookie: participantCookie,
      });
      const todayDate = readStringAt(todayResp.body, ["result", "accountDate"]);
      const revise = {
        habitId,
        expectedVersion: 1,
        effectiveFrom: addCalendarDays(todayDate, 1),
        dailyTarget: 30,
        weekdays: [1],
        requestKey: randomUUID(),
      };
      const revisionsAccess = await Promise.all([
        callServerFn("reviseGoal", { method: "POST", data: revise }),
        callServerFn("reviseGoal", {
          method: "POST",
          cookie: managerCookie,
          data: revise,
        }),
        callServerFn("reviseGoal", {
          method: "POST",
          cookie: otherCookie,
          data: { ...revise, participantId: participantA.id },
        }),
      ]);
      expect(revisionsAccess.map(({ status }) => status)).toEqual([
        401, 403, 404,
      ]);
      expect(
        await callServerFn("getTrackingWorkspace", {
          method: "GET",
          cookie: participantCookie,
        })
      ).toMatchObject({
        status: 200,
        body: {
          result: {
            habitWorkspace: {
              accountDate: todayDate,
              items: [{ id: habitId, version: 1, pendingGoal: null }],
            },
            todayWorkspace: { accountDate: todayDate },
          },
        },
      });

      expect(
        await callServerFn("getToday", {
          method: "GET",
          cookie: managerCookie,
        })
      ).toMatchObject({ status: 403 });

      expect(
        await callServerFn("createEntry", {
          method: "POST",
          cookie: managerCookie,
          data: {
            habitId,
            activityDate: todayDate,
            amount: 25,
            requestKey: "m1",
          },
        })
      ).toMatchObject({ status: 403 });

      expect(
        await callServerFn("createEntry", {
          method: "POST",
          cookie: otherCookie,
          data: {
            habitId,
            activityDate: todayDate,
            amount: 25,
            requestKey: "b1",
          },
        })
      ).toMatchObject({ status: 404 });

      expect(
        await callServerFn("createEntry", {
          method: "POST",
          cookie: participantCookie,
          headers: { origin: "https://evil.example" },
          data: {
            habitId,
            activityDate: todayDate,
            amount: 25,
            requestKey: "csrf-1",
          },
        })
      ).toMatchObject({ status: 403 });

      const invalidResponse = await callServerFn("createEntry", {
        method: "POST",
        cookie: participantCookie,
        data: {
          habitId,
          activityDate: todayDate,
          amount: 4,
          requestKey: "bad-1",
        },
      });
      expect(invalidResponse.status).toBe(400);
      expect(readStringAt(invalidResponse.body, ["result", "kind"])).toBe(
        "invalid"
      );
      expect(
        readStringAt(invalidResponse.body, ["result", "fieldErrors", "amount"])
      ).toMatch(/5 to 45/u);

      const firstKey = randomUUID();
      expect(
        await callServerFn("createEntry", {
          method: "POST",
          cookie: participantCookie,
          data: {
            habitId,
            activityDate: todayDate,
            amount: 25,
            requestKey: firstKey,
          },
        })
      ).toMatchObject({
        status: 200,
        body: { result: { kind: "created", dailyTotal: 25 } },
      });

      expect(
        await callServerFn("createEntry", {
          method: "POST",
          cookie: participantCookie,
          data: {
            habitId,
            activityDate: todayDate,
            amount: 25,
            requestKey: firstKey,
          },
        })
      ).toMatchObject({
        status: 200,
        body: { result: { kind: "replayed", dailyTotal: 25 } },
      });

      expect(
        await callServerFn("createEntry", {
          method: "POST",
          cookie: participantCookie,
          data: {
            habitId,
            activityDate: todayDate,
            amount: 30,
            requestKey: firstKey,
          },
        })
      ).toMatchObject({
        status: 409,
        body: { result: { kind: "conflict" } },
      });

      await callServerFn("createEntry", {
        method: "POST",
        cookie: participantCookie,
        data: {
          habitId,
          activityDate: todayDate,
          amount: 25,
          requestKey: randomUUID(),
        },
      });
      await callServerFn("createEntry", {
        method: "POST",
        cookie: participantCookie,
        data: {
          habitId,
          activityDate: todayDate,
          amount: 25,
          requestKey: randomUUID(),
        },
      });

      expect(
        await callServerFn("getToday", {
          method: "GET",
          cookie: participantCookie,
        })
      ).toMatchObject({
        status: 200,
        body: {
          result: {
            scheduled: [
              {
                progress: {
                  dailyTotal: 75,
                  percentage: 125,
                  visualFillPercent: 100,
                  completed: true,
                },
              },
            ],
          },
        },
      });

      const reload = await fetch(origin, {
        headers: { cookie: participantCookie },
      });
      const html = await reload.text();
      expect(reload.status).toBe(200);
      expect(html).toContain("Today");
      expect(html).toContain("125%");
      expect(html).toContain("Completed");

      const otherReload = await fetch(origin, {
        headers: { cookie: otherCookie },
      });
      expect(await otherReload.text()).not.toContain("125%");

      const managerReload = await fetch(origin, {
        headers: { cookie: managerCookie },
      });
      expect(await managerReload.text()).not.toContain("Scheduled for today");

      const correction = {
        habitId,
        entryId: "missing",
        expectedVersion: 1,
        requestKey: "private-entry",
      };
      const [visitorHistory, managerHistory, otherHistory] = await Promise.all([
        callServerFn("getHistory", { method: "GET", data: { habitId } }),
        callServerFn("getHistory", {
          method: "GET",
          data: { habitId },
          cookie: managerCookie,
        }),
        callServerFn("getHistory", {
          method: "GET",
          data: { habitId },
          cookie: otherCookie,
        }),
      ]);
      expect(visitorHistory.status).toBe(401);
      expect(managerHistory.status).toBe(403);
      expect(otherHistory.status).toBe(404);

      const correctionAccess = [
        { cookie: undefined, status: 401 },
        { cookie: managerCookie, status: 403 },
        { cookie: otherCookie, status: 404 },
      ];
      const endpoints = ["updateEntry", "deleteEntry"] as const;
      await Promise.all(
        endpoints.flatMap((endpoint) =>
          correctionAccess.map(async ({ cookie, status }) => {
            const data =
              endpoint === "updateEntry"
                ? { ...correction, activityDate: todayDate, amount: 25 }
                : correction;
            const response = await callServerFn(endpoint, {
              method: "POST",
              data,
              cookie,
            });
            expect(response.status, endpoint).toBe(status);
          })
        )
      );

      // AC-F08-3 / AC-F08-4: archiveHabit HTTP auth, validation, idempotency, and post-archive goal rejection.
      const tomorrowDate = addCalendarDays(todayDate, 1);
      const archiveKey = randomUUID();
      const archivePayload = {
        habitId,
        expectedVersion: 1,
        archivedFrom: tomorrowDate,
        requestKey: archiveKey,
      };
      const [
        anonArchive,
        managerArchive,
        otherArchive,
        badArchive,
        nulHabitArchive,
        nulKeyArchive,
      ] = await Promise.all([
        callServerFn("archiveHabit", {
          method: "POST",
          data: archivePayload,
        }),
        callServerFn("archiveHabit", {
          method: "POST",
          cookie: managerCookie,
          data: archivePayload,
        }),
        callServerFn("archiveHabit", {
          method: "POST",
          cookie: otherCookie,
          data: archivePayload,
        }),
        callServerFn("archiveHabit", {
          method: "POST",
          cookie: participantCookie,
          data: { ...archivePayload, expectedVersion: 0 },
        }),
        callServerFn("archiveHabit", {
          method: "POST",
          cookie: participantCookie,
          data: { ...archivePayload, habitId: `${habitId}\u0000` },
        }),
        callServerFn("archiveHabit", {
          method: "POST",
          cookie: participantCookie,
          data: { ...archivePayload, requestKey: `${archiveKey}\u0000` },
        }),
      ]);
      expect(anonArchive.status).toBe(401);
      expect(managerArchive.status).toBe(403);
      expect(otherArchive.status).toBe(404);
      expect(badArchive).toMatchObject({
        status: 400,
        body: { result: { kind: "invalid" } },
      });
      expect(nulHabitArchive).toMatchObject({
        status: 400,
        body: { result: { kind: "invalid" } },
      });
      expect(nulKeyArchive).toMatchObject({
        status: 400,
        body: { result: { kind: "invalid" } },
      });

      expect(
        await callServerFn("archiveHabit", {
          method: "POST",
          cookie: participantCookie,
          data: archivePayload,
        })
      ).toMatchObject({
        status: 200,
        body: { result: { kind: "archived", archivedFrom: tomorrowDate } },
      });

      expect(
        await callServerFn("archiveHabit", {
          method: "POST",
          cookie: participantCookie,
          data: archivePayload,
        })
      ).toMatchObject({
        status: 200,
        body: { result: { kind: "replayed", archivedFrom: tomorrowDate } },
      });

      expect(
        await callServerFn("archiveHabit", {
          method: "POST",
          cookie: participantCookie,
          data: {
            ...archivePayload,
            expectedVersion: 2,
            requestKey: randomUUID(),
          },
        })
      ).toMatchObject({
        status: 409,
        body: { result: { kind: "conflict" } },
      });

      expect(
        await callServerFn("reviseGoal", {
          method: "POST",
          cookie: participantCookie,
          data: {
            habitId,
            expectedVersion: 2,
            effectiveFrom: tomorrowDate,
            dailyTarget: 30,
            weekdays: [1, 2, 3, 4, 5],
            requestKey: randomUUID(),
          },
        })
      ).toMatchObject({
        status: 409,
        body: { result: { kind: "conflict" } },
      });
    } finally {
      if (child.pid !== undefined) {
        if (process.platform === "win32") {
          spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
            stdio: "ignore",
          });
        } else {
          try {
            process.kill(-child.pid, "SIGTERM");
          } catch {
            child.kill("SIGTERM");
          }
        }
      }
      await stopped;
    }
  }
);

test("AC-F08-3 / AC-F08-4: archiving retains today’s obligation and history, rejects post-archive activity, preserves eligible corrections, and isolates a fresh Habit", async () => {
  const template = await createStudyTemplate();
  let fakeNow = new Date("2026-11-16T12:00:00+07:00");
  const clockedHabits = createHabitService(database, { now: () => fakeNow });
  const clockedEntries = createEntryService(database, { now: () => fakeNow });

  const { habit: first } = await clockedHabits.createHabit(participantA, {
    templateId: template.id,
    templateVersion: template.version,
    dailyTarget: 60,
    weekdays: [1, 2, 3, 4, 5],
  });

  // Record 40 minutes on Monday 2026-11-16.
  await clockedEntries.createEntry(participantA, {
    habitId: first.id,
    activityDate: "2026-11-16",
    amount: 40,
    requestKey: randomUUID(),
  });

  // On Tuesday 2026-11-17, schedule a goal revision for Wednesday then archive from Wednesday.
  fakeNow = new Date("2026-11-17T12:00:00+07:00");
  await clockedHabits.reviseGoal(participantA, {
    habitId: first.id,
    expectedVersion: first.version,
    effectiveFrom: "2026-11-18",
    dailyTarget: 30,
    weekdays: [3],
    requestKey: randomUUID(),
  });
  await clockedHabits.archiveHabit(participantA, {
    habitId: first.id,
    expectedVersion: first.version + 1,
    archivedFrom: "2026-11-18",
    requestKey: randomUUID(),
  });

  // Tuesday 2026-11-17 remains scheduled and writable under the 60-minute target.
  const tuesdayBefore = await clockedEntries.getToday(participantA);
  expect(tuesdayBefore.scheduled).toHaveLength(1);
  expect(tuesdayBefore.scheduled[0]?.habit.archivedFrom).toBe("2026-11-18");
  expect(tuesdayBefore.scheduled[0]?.progress.dailyTarget).toBe(60);

  const tuesdayEntry = await clockedEntries.createEntry(participantA, {
    habitId: first.id,
    activityDate: "2026-11-17",
    amount: 25,
    requestKey: randomUUID(),
  });
  expect(tuesdayEntry.dailyTotal).toBe(25);

  // Advance to Wednesday 2026-11-18 (exclusive archive date).
  fakeNow = new Date("2026-11-18T12:00:00+07:00");
  const wednesdayToday = await clockedEntries.getToday(participantA);
  expect(wednesdayToday.scheduled).toEqual([]);
  expect(wednesdayToday.unscheduled).toEqual([]);

  // New activity on the archive date is rejected.
  await expect(
    clockedEntries.createEntry(participantA, {
      habitId: first.id,
      activityDate: "2026-11-18",
      amount: 20,
      requestKey: randomUUID(),
    })
  ).rejects.toMatchObject({ status: 400 });

  // Moving an eligible entry onto the archive date is rejected.
  await expect(
    clockedEntries.updateEntry(participantA, {
      habitId: first.id,
      entryId: tuesdayEntry.entry.id,
      expectedVersion: tuesdayEntry.entry.version,
      activityDate: "2026-11-18",
      amount: 25,
      requestKey: randomUUID(),
    })
  ).rejects.toMatchObject({ status: 400 });

  // Eligible correction before the archive date succeeds and recalculates completion.
  expect(
    await clockedEntries.updateEntry(participantA, {
      habitId: first.id,
      entryId: tuesdayEntry.entry.id,
      expectedVersion: tuesdayEntry.entry.version,
      activityDate: "2026-11-17",
      amount: 45,
      requestKey: randomUUID(),
    })
  ).toEqual({ kind: "applied" });
  await clockedEntries.createEntry(participantA, {
    habitId: first.id,
    activityDate: "2026-11-17",
    amount: 15,
    requestKey: randomUUID(),
  });

  const archivedHistory = await clockedEntries.getHistory(participantA, {
    habitId: first.id,
  });
  expect(archivedHistory.writableMaxDate).toBe("2026-11-17");
  const tuesdayHistory = archivedHistory.days.find(
    (day) => day.date === "2026-11-17"
  );
  expect(tuesdayHistory?.progress).toMatchObject({
    scheduled: true,
    dailyTarget: 60,
    dailyTotal: 60,
    completed: true,
  });
  expect(
    archivedHistory.days.find((day) => day.date === "2026-11-18")
  ).toBeUndefined();

  // Starting a fresh Habit from the same template on 2026-11-18 has separate history and zero progress.
  const fresh = await clockedHabits.createHabit(participantA, {
    templateId: template.id,
    templateVersion: template.version,
    dailyTarget: 30,
    weekdays: [1, 2, 3, 4, 5],
  });
  expect(fresh.kind).toBe("created");
  expect(fresh.habit.id).not.toBe(first.id);

  const freshToday = await clockedEntries.getToday(participantA);
  expect(freshToday.scheduled).toHaveLength(1);
  expect(freshToday.scheduled[0]?.habit.id).toBe(fresh.habit.id);
  expect(freshToday.scheduled[0]?.progress.dailyTotal).toBe(0);

  const freshHistory = await clockedEntries.getHistory(participantA, {
    habitId: fresh.habit.id,
  });
  expect(freshHistory.days.every((day) => day.entries.length === 0)).toBe(true);

  // Advance to Thursday 2026-11-19 (after the archive date): new activity on 2026-11-19 is rejected,
  // while pre-archive history remains intact and eligible within the 7-day window.
  fakeNow = new Date("2026-11-19T12:00:00+07:00");
  await expect(
    clockedEntries.createEntry(participantA, {
      habitId: first.id,
      activityDate: "2026-11-19",
      amount: 15,
      requestKey: randomUUID(),
    })
  ).rejects.toMatchObject({ status: 400 });
  const laterArchivedHistory = await clockedEntries.getHistory(participantA, {
    habitId: first.id,
  });
  expect(laterArchivedHistory.writableMaxDate).toBe("2026-11-17");
  expect(
    laterArchivedHistory.days.some((day) => day.date === "2026-11-16")
  ).toBe(true);
});

test("AC-F10-1/2: Today evaluates Reminder due state across local time, completion, disable, Goal Revision, midnight, and archive", async () => {
  const template = await createStudyTemplate();
  // Monday 2026-11-16 at 17:59 Asia/Bangkok
  let fakeNow = new Date("2026-11-16T17:59:00+07:00");
  const clockedHabits = createHabitService(database, { now: () => fakeNow });
  const clockedEntries = createEntryService(database, { now: () => fakeNow });

  const { habit } = await clockedHabits.createHabit(participantA, {
    templateId: template.id,
    templateVersion: template.version,
    dailyTarget: 60,
    weekdays: [1, 2, 3, 4, 5],
  });
  await clockedHabits.setReminder(participantA, {
    habitId: habit.id,
    expectedVersion: habit.version,
    reminderTime: "18:00",
    requestKey: randomUUID(),
  });

  // Before 18:00: not due
  const beforeDue = await clockedEntries.getToday(participantA);
  expect(beforeDue.scheduled[0]).toMatchObject({
    habit: { id: habit.id, reminderTime: "18:00" },
    reminderDue: false,
  });

  // At 18:00 with unmet target: due
  fakeNow = new Date("2026-11-16T18:00:00+07:00");
  const atDue = await clockedEntries.getToday(participantA);
  expect(atDue.scheduled[0]).toMatchObject({
    habit: { id: habit.id, reminderTime: "18:00" },
    reminderDue: true,
  });

  // Partial entry still unmet: still due
  await clockedEntries.createEntry(participantA, {
    habitId: habit.id,
    activityDate: "2026-11-16",
    amount: 30,
    requestKey: randomUUID(),
  });
  const afterPartial = await clockedEntries.getToday(participantA);
  expect(afterPartial.scheduled[0]).toMatchObject({
    progress: { dailyTotal: 30, completed: false },
    reminderDue: true,
  });

  // Completing the target clears the due indicator
  await clockedEntries.createEntry(participantA, {
    habitId: habit.id,
    activityDate: "2026-11-16",
    amount: 30,
    requestKey: randomUUID(),
  });
  const afterComplete = await clockedEntries.getToday(participantA);
  expect(afterComplete.scheduled[0]).toMatchObject({
    progress: { dailyTotal: 60, completed: true },
    reminderDue: false,
  });

  // Revise schedule for tomorrow (Tuesday 2026-11-17) so Tuesday is unscheduled (only Wednesday)
  await clockedHabits.reviseGoal(participantA, {
    habitId: habit.id,
    expectedVersion: 2,
    effectiveFrom: "2026-11-17",
    dailyTarget: 60,
    weekdays: [3],
    requestKey: randomUUID(),
  });

  // Advance across midnight to Tuesday 2026-11-17 at 19:00: unscheduled -> no due indicator
  fakeNow = new Date("2026-11-17T19:00:00+07:00");
  const unscheduledDay = await clockedEntries.getToday(participantA);
  expect(unscheduledDay.scheduled).toHaveLength(0);
  expect(unscheduledDay.unscheduled[0]).toMatchObject({
    habit: { id: habit.id, reminderTime: "18:00" },
    progress: { scheduled: false },
    reminderDue: false,
  });

  // Advance to Wednesday 2026-11-18 at 19:00: scheduled & unmet -> due again, then disable clears it
  fakeNow = new Date("2026-11-18T19:00:00+07:00");
  const wednesdayDue = await clockedEntries.getToday(participantA);
  expect(wednesdayDue.scheduled[0]).toMatchObject({
    reminderDue: true,
  });
  await clockedHabits.setReminder(participantA, {
    habitId: habit.id,
    expectedVersion: 3,
    reminderTime: null,
    requestKey: randomUUID(),
  });
  const afterDisable = await clockedEntries.getToday(participantA);
  expect(afterDisable.scheduled[0]).toMatchObject({
    habit: { reminderTime: null },
    reminderDue: false,
  });

  // Re-enable reminder and archive from tomorrow (2026-11-19): archived date has no Today item/indicator
  await clockedHabits.setReminder(participantA, {
    habitId: habit.id,
    expectedVersion: 4,
    reminderTime: "18:00",
    requestKey: randomUUID(),
  });
  await clockedHabits.archiveHabit(participantA, {
    habitId: habit.id,
    expectedVersion: 5,
    archivedFrom: "2026-11-19",
    requestKey: randomUUID(),
  });
  fakeNow = new Date("2026-11-19T19:00:00+07:00");
  const archivedDay = await clockedEntries.getToday(participantA);
  expect(archivedDay.scheduled).toHaveLength(0);
  expect(archivedDay.unscheduled).toHaveLength(0);
});
