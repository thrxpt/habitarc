/* eslint-disable no-await-in-loop, promise/avoid-new -- Ordered HTTP matrix checks and child-process lifecycle management. */
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:net";

import { defaultSerovalDeserializerPlugins } from "@tanstack/react-router/ssr/server";
import { Pool } from "pg";
import { fromCrossJSON, toJSONAsync } from "seroval";
import type { SerovalNode } from "seroval";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";

import { addCalendarDays } from "../src/calendar";
import { createDatabase } from "../src/server/database";
import { migrate } from "../src/server/migrate";
import { provisionAccounts } from "../src/server/provision";

const databaseURL = process.env.TEST_DATABASE_URL;
if (databaseURL === undefined || databaseURL.length === 0) {
  throw new Error(
    "TEST_DATABASE_URL must name a disposable PostgreSQL database."
  );
}

const databaseName = `access_${randomUUID().replaceAll("-", "")}`;
const isolatedURL = new URL(databaseURL);
isolatedURL.pathname = `/${databaseName}`;

const control = new Pool({ connectionString: databaseURL });
const pool = new Pool({ connectionString: isolatedURL.toString(), max: 5 });
const database = createDatabase(pool);

const password = randomBytes(24).toString("base64url");
const secret = randomBytes(48).toString("base64");
const accounts = [
  {
    name: "Matrix Participant A",
    email: "matrix-a@example.test",
    password,
    role: "participant",
    timezone: "Asia/Bangkok",
  },
  {
    name: "Matrix Participant B",
    email: "matrix-b@example.test",
    password,
    role: "participant",
    timezone: "Asia/Bangkok",
  },
  {
    name: "Matrix Program Manager",
    email: "matrix-m@example.test",
    password,
    role: "program-manager",
  },
];

const SERVER_FUNCTION_NAMES = [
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

type ServerFunctionName = (typeof SERVER_FUNCTION_NAMES)[number];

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

const cookieFrom = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");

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

const createServerFnClient = async (origin: string) => {
  const module = await fetch(`${origin}/src/server/functions.ts`);
  if (!module.ok) {
    throw new Error("Could not load compiled server functions.");
  }
  const source = await module.text();
  const ids = new Map<ServerFunctionName, string>();
  for (const name of SERVER_FUNCTION_NAMES) {
    const pattern = new RegExp(
      `\\b${name}\\b[\\s\\S]*?createClientRpc\\("(?<id>[^"]+)"\\)`,
      "u"
    );
    const id = pattern.exec(source)?.groups?.id;
    if (id === undefined || id.length === 0) {
      throw new Error(`Missing compiled server function: ${name}`);
    }
    ids.set(name, id);
  }
  expect(new Set(ids.values()).size).toBe(SERVER_FUNCTION_NAMES.length);

  return async (
    name: ServerFunctionName,
    options: {
      method?: "GET" | "POST";
      data?: unknown;
      cookie?: string;
      headers?: Record<string, string>;
      omitOrigin?: boolean;
    } = {}
  ) => {
    const id = ids.get(name);
    if (id === undefined) {
      throw new Error(`Missing server function id: ${name}`);
    }
    const method = options.method ?? SERVER_FUNCTION_METHODS[name];
    const url = new URL(`/_serverFn/${id}`, origin);
    const headers: Record<string, string> = {
      cookie: options.cookie ?? "",
      "x-tsr-serverFn": "true",
      accept: "application/json",
    };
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
      if (options.omitOrigin !== true) {
        headers.origin = origin;
      }
      body = JSON.stringify(
        await toJSONAsync(
          options.data === undefined ? {} : { data: options.data }
        )
      );
    }
    if (options.headers) {
      Object.assign(headers, options.headers);
    }
    const response = await fetch(url, { method, headers, body });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      const serialized: unknown = JSON.parse(text);
      // eslint-disable-next-line typescript/no-unsafe-type-assertion -- Running TanStack Start emits Seroval payloads; Seroval validates and decodes them.
      parsed = fromCrossJSON(serialized as SerovalNode, {
        refs: new Map(),
        plugins: defaultSerovalDeserializerPlugins,
      });
    } catch {
      // Plain error responses (e.g., origin or method rejections) remain text.
    }
    return { status: response.status, headers: response.headers, body: parsed };
  };
};

beforeAll(async () => {
  await control.query(`CREATE DATABASE "${databaseName}"`);
  await migrate(pool);
  await provisionAccounts(
    database,
    {
      baseURL: "https://habitarc.example",
      secret,
      production: true,
      proxy: "cloud-run",
    },
    accounts
  );
});

afterAll(async () => {
  await pool.end();
  await control.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
  await control.end();
});

test(
  "every protected server function, SSR route, and auth endpoint enforces anonymous, role, cross-participant, origin, session, header, and throttle protections",
  { timeout: 60_000 },
  async () => {
    const port = await allocatePort();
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
          BETTER_AUTH_SECRET: secret,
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
        }, 25_000);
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

      const callServerFn = await createServerFnClient(origin);
      const signIn = async (email: string) => {
        const response = await fetch(`${origin}/api/auth/sign-in/email`, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
        expect(response.status).toBe(200);
        return cookieFrom(response);
      };

      const cookieA = await signIn("matrix-a@example.test");
      const cookieB = await signIn("matrix-b@example.test");
      const cookieM = await signIn("matrix-m@example.test");

      const identityA = await callServerFn("getIdentity", { cookie: cookieA });
      const participantAId = readStringAt(identityA.body, ["result", "id"]);

      // Seed manager template, Participant A Habit + Entry, and Participant B Habit.
      const templateOneRes = await callServerFn("createTemplate", {
        cookie: cookieM,
        data: {
          name: "Matrix Private Study",
          description: "Manager template for access matrix",
          unit: "minutes",
          entryMinimum: 5,
          entryMaximum: 45,
        },
      });
      expect(templateOneRes.status).toBe(200);
      const templateOneId = readStringAt(templateOneRes.body, ["result", "id"]);

      const templateTwoRes = await callServerFn("createTemplate", {
        cookie: cookieM,
        data: {
          name: "Matrix Separate Study",
          description: "Second template",
          unit: "minutes",
          entryMinimum: 5,
          entryMaximum: 45,
        },
      });
      expect(templateTwoRes.status).toBe(200);
      const templateTwoId = readStringAt(templateTwoRes.body, ["result", "id"]);

      const templateThreeRes = await callServerFn("createTemplate", {
        cookie: cookieM,
        data: {
          name: "Matrix Unused Template",
          description: "For spoofed owner test",
          unit: "counts",
          entryMinimum: 1,
          entryMaximum: 50,
        },
      });
      expect(templateThreeRes.status).toBe(200);
      const templateThreeId = readStringAt(templateThreeRes.body, [
        "result",
        "id",
      ]);

      const habitARes = await callServerFn("createHabit", {
        cookie: cookieA,
        data: {
          templateId: templateOneId,
          templateVersion: 1,
          dailyTarget: 60,
          weekdays: [1, 2, 3, 4, 5, 6, 7],
        },
      });
      expect(habitARes.status).toBe(200);
      const habitAId = readStringAt(habitARes.body, ["result", "habit", "id"]);

      const habitBRes = await callServerFn("createHabit", {
        cookie: cookieB,
        data: {
          templateId: templateTwoId,
          templateVersion: 1,
          dailyTarget: 40,
          weekdays: [1, 2, 3, 4, 5, 6, 7],
        },
      });
      expect(habitBRes.status).toBe(200);
      const habitBId = readStringAt(habitBRes.body, ["result", "habit", "id"]);

      const todayARes = await callServerFn("getToday", { cookie: cookieA });
      expect(todayARes.status).toBe(200);
      const accountDate = readStringAt(todayARes.body, [
        "result",
        "accountDate",
      ]);
      const tomorrowDate = addCalendarDays(accountDate, 1);

      const entryARes = await callServerFn("createEntry", {
        cookie: cookieA,
        data: {
          habitId: habitAId,
          activityDate: accountDate,
          amount: 37,
          requestKey: randomUUID(),
        },
      });
      expect(entryARes.status).toBe(200);
      const entryAId = readStringAt(entryARes.body, ["result", "entry", "id"]);

      const templateEditDraft = {
        templateId: templateOneId,
        templateVersion: 1,
        name: "Tampered Template",
        description: "Unauthorized edit",
        unit: "minutes",
        entryMinimum: 5,
        entryMaximum: 45,
      };
      const templateArchiveDraft = {
        templateId: templateOneId,
        templateVersion: 1,
      };
      const habitCreateDraft = {
        templateId: templateOneId,
        templateVersion: 1,
        dailyTarget: 30,
        weekdays: [1],
      };
      const goalReviseDraft = {
        habitId: habitAId,
        expectedVersion: 1,
        effectiveFrom: tomorrowDate,
        dailyTarget: 30,
        weekdays: [1],
        requestKey: randomUUID(),
      };
      const archiveHabitDraft = {
        habitId: habitAId,
        expectedVersion: 1,
        archivedFrom: tomorrowDate,
        requestKey: randomUUID(),
      };
      const reminderDraft = {
        habitId: habitAId,
        expectedVersion: 1,
        reminderTime: "18:00",
        requestKey: randomUUID(),
      };
      const createEntryDraft = {
        habitId: habitAId,
        activityDate: accountDate,
        amount: 20,
        requestKey: randomUUID(),
      };
      const updateEntryDraft = {
        habitId: habitAId,
        entryId: entryAId,
        expectedVersion: 1,
        activityDate: accountDate,
        amount: 22,
        requestKey: randomUUID(),
      };
      const deleteEntryDraft = {
        habitId: habitAId,
        entryId: entryAId,
        expectedVersion: 1,
        requestKey: randomUUID(),
      };

      // 1. Anonymous requests across all 18 server functions and SSR routes.
      expect(await callServerFn("getIdentity")).toMatchObject({
        status: 200,
        body: { result: null },
      });
      const anonPayloads: {
        name: Exclude<ServerFunctionName, "getIdentity">;
        data?: unknown;
        expectedBody?: unknown;
      }[] = [
        { name: "getWorkspace", data: "participant" },
        { name: "listTemplates" },
        { name: "createTemplate", data: templateEditDraft },
        { name: "updateTemplate", data: templateEditDraft },
        { name: "archiveTemplate", data: templateArchiveDraft },
        { name: "listHabits" },
        { name: "createHabit", data: habitCreateDraft },
        { name: "reviseGoal", data: goalReviseDraft },
        { name: "archiveHabit", data: archiveHabitDraft },
        { name: "setReminder", data: reminderDraft },
        { name: "getToday" },
        { name: "getTrackingWorkspace" },
        {
          name: "getHistory",
          data: { habitId: habitAId },
          expectedBody: { result: null },
        },
        {
          name: "getReport",
          data: { habitId: habitAId, windowDays: 7 },
          expectedBody: { result: null },
        },
        { name: "createEntry", data: createEntryDraft },
        { name: "updateEntry", data: updateEntryDraft },
        { name: "deleteEntry", data: deleteEntryDraft },
      ];
      const anonResults = await Promise.all(
        anonPayloads.map(async ({ name, data, expectedBody }) => ({
          name,
          expectedBody,
          response: await callServerFn(name, { data }),
        }))
      );
      for (const { name, expectedBody, response } of anonResults) {
        expect(response.status, `anonymous ${name}`).toBe(401);
        expect(response.headers.get("cache-control")).toContain("no-store");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        if (expectedBody !== undefined) {
          expect(response.body).toEqual(expectedBody);
        }
      }

      const [
        anonHome,
        anonHistoryPage,
        anonReportPage,
        anonReportBare,
        anonBareReportFn,
      ] = await Promise.all([
        fetch(origin),
        fetch(`${origin}/habits/${habitAId}/history`),
        fetch(`${origin}/reports?habitId=${habitAId}`),
        fetch(`${origin}/reports`),
        callServerFn("getReport", { data: {} }),
      ]);
      expect(anonHome.status).toBe(200);
      expect(anonHome.headers.get("cache-control")).toContain("no-store");
      expect(anonHome.headers.get("x-content-type-options")).toBe("nosniff");
      const anonHomeHtml = await anonHome.text();
      expect(anonHomeHtml).toContain("Sign in to Habitarc");
      expect(anonHomeHtml).not.toContain(habitAId);
      expect(anonHomeHtml).not.toContain("Matrix Private Study");

      expect(anonHistoryPage.status).toBe(401);
      expect(await anonHistoryPage.text()).not.toContain("37 minutes");
      expect(anonReportPage.status).toBe(401);
      expect(await anonReportPage.text()).not.toContain("Matrix Private Study");
      expect(anonReportBare.status).toBe(401);
      expect(anonBareReportFn.status).toBe(401);
      expect(anonBareReportFn.body).toEqual({ result: null });

      // 2. Wrong-role checks: Participant -> Manager operations; Manager -> Participant operations.
      const participantForbidden: {
        name: ServerFunctionName;
        data?: unknown;
      }[] = [
        { name: "getWorkspace", data: "program-manager" },
        { name: "createTemplate", data: templateEditDraft },
        { name: "updateTemplate", data: templateEditDraft },
        { name: "archiveTemplate", data: templateArchiveDraft },
      ];
      const participantForbiddenResults = await Promise.all(
        participantForbidden.map(async ({ name, data }) => ({
          name,
          response: await callServerFn(name, { cookie: cookieA, data }),
        }))
      );
      for (const { name, response } of participantForbiddenResults) {
        expect(response.status, `participant ${name}`).toBe(403);
      }

      const managerForbidden: {
        name: ServerFunctionName;
        data?: unknown;
        expectedBody?: unknown;
      }[] = [
        { name: "getWorkspace", data: "participant" },
        { name: "listHabits" },
        { name: "createHabit", data: habitCreateDraft },
        { name: "reviseGoal", data: goalReviseDraft },
        { name: "archiveHabit", data: archiveHabitDraft },
        { name: "setReminder", data: reminderDraft },
        { name: "getToday" },
        { name: "getTrackingWorkspace" },
        {
          name: "getHistory",
          data: { habitId: habitAId },
          expectedBody: { result: null },
        },
        {
          name: "getReport",
          data: { habitId: habitAId, windowDays: 7 },
          expectedBody: { result: null },
        },
        { name: "createEntry", data: createEntryDraft },
        { name: "updateEntry", data: updateEntryDraft },
        { name: "deleteEntry", data: deleteEntryDraft },
      ];
      const managerForbiddenResults = await Promise.all(
        managerForbidden.map(async ({ name, data, expectedBody }) => ({
          name,
          expectedBody,
          response: await callServerFn(name, { cookie: cookieM, data }),
        }))
      );
      for (const { name, expectedBody, response } of managerForbiddenResults) {
        expect(response.status, `manager ${name}`).toBe(403);
        if (expectedBody !== undefined) {
          expect(response.body).toEqual(expectedBody);
        }
      }

      const [
        managerHome,
        managerHistoryPage,
        managerReportPage,
        managerReportBare,
        managerBareReportFn,
      ] = await Promise.all([
        fetch(origin, { headers: { cookie: cookieM } }),
        fetch(`${origin}/habits/${habitAId}/history`, {
          headers: { cookie: cookieM },
        }),
        fetch(`${origin}/reports?habitId=${habitAId}`, {
          headers: { cookie: cookieM },
        }),
        fetch(`${origin}/reports`, {
          headers: { cookie: cookieM },
        }),
        callServerFn("getReport", { cookie: cookieM, data: {} }),
      ]);
      expect(managerHome.status).toBe(200);
      expect(managerHome.headers.get("cache-control")).toContain("no-store");
      expect(managerHome.headers.get("x-content-type-options")).toBe("nosniff");
      const managerHomeHtml = await managerHome.text();
      expect(managerHomeHtml).toContain("Activity Templates");
      expect(managerHomeHtml).not.toContain(habitAId);
      expect(managerHomeHtml).not.toContain("37 minutes");
      expect(managerHistoryPage.status).toBe(403);
      expect(await managerHistoryPage.text()).not.toContain("37 minutes");
      expect(managerReportPage.status).toBe(403);
      expect(await managerReportPage.text()).not.toContain(
        "Matrix Private Study"
      );
      expect(managerReportBare.status).toBe(403);
      expect(managerBareReportFn.status).toBe(403);
      expect(managerBareReportFn.body).toEqual({ result: null });

      // 3. Cross-participant isolation: Participant B reads & writes never touch Participant A.
      const [habitsB, todayB, trackingB, homeB] = await Promise.all([
        callServerFn("listHabits", { cookie: cookieB }),
        callServerFn("getToday", { cookie: cookieB }),
        callServerFn("getTrackingWorkspace", { cookie: cookieB }),
        fetch(origin, { headers: { cookie: cookieB } }),
      ]);
      expect(habitsB.status).toBe(200);
      expect(todayB.status).toBe(200);
      expect(trackingB.status).toBe(200);
      expect(trackingB.headers.get("cache-control")).toContain("no-store");
      expect(trackingB.headers.get("x-content-type-options")).toBe("nosniff");
      expect(homeB.status).toBe(200);
      expect(homeB.headers.get("cache-control")).toContain("no-store");
      expect(homeB.headers.get("x-content-type-options")).toBe("nosniff");
      for (const serialized of [
        JSON.stringify(habitsB.body),
        JSON.stringify(todayB.body),
        JSON.stringify(trackingB.body),
        await homeB.text(),
      ]) {
        expect(serialized).not.toContain(habitAId);
        expect(serialized).not.toContain(entryAId);
        expect(serialized).not.toContain("37 minutes");
        expect(serialized).not.toContain("matrix-a@example.test");
      }

      // Spoofed participantId on createHabit binds strictly to the session owner (B).
      const spoofedCreate = await callServerFn("createHabit", {
        cookie: cookieB,
        data: {
          templateId: templateThreeId,
          templateVersion: 1,
          dailyTarget: 20,
          weekdays: [1, 2],
          participantId: participantAId,
        },
      });
      expect(spoofedCreate.status).toBe(200);
      const spoofedHabitId = readStringAt(spoofedCreate.body, [
        "result",
        "habit",
        "id",
      ]);
      const [habitsA, habitsBAfterSpoof] = await Promise.all([
        callServerFn("listHabits", { cookie: cookieA }),
        callServerFn("listHabits", { cookie: cookieB }),
      ]);
      expect(JSON.stringify(habitsA.body)).not.toContain(spoofedHabitId);
      expect(JSON.stringify(habitsBAfterSpoof.body)).toContain(spoofedHabitId);

      // Cross-participant targeted reads & mutations return indistinguishable 404.
      const crossParticipantCases: {
        name: ServerFunctionName;
        data: unknown;
        expectedBody?: unknown;
      }[] = [
        {
          name: "reviseGoal",
          data: { ...goalReviseDraft, requestKey: randomUUID() },
        },
        {
          name: "archiveHabit",
          data: { ...archiveHabitDraft, requestKey: randomUUID() },
        },
        {
          name: "setReminder",
          data: { ...reminderDraft, requestKey: randomUUID() },
        },
        {
          name: "getHistory",
          data: { habitId: habitAId },
          expectedBody: { result: null },
        },
        {
          name: "getReport",
          data: { habitId: habitAId, windowDays: 7 },
          expectedBody: { result: null },
        },
        {
          name: "createEntry",
          data: { ...createEntryDraft, requestKey: randomUUID() },
        },
        {
          name: "updateEntry",
          data: { ...updateEntryDraft, requestKey: randomUUID() },
        },
        {
          name: "updateEntry",
          data: {
            ...updateEntryDraft,
            habitId: habitBId,
            requestKey: randomUUID(),
          },
        },
        {
          name: "deleteEntry",
          data: { ...deleteEntryDraft, requestKey: randomUUID() },
        },
        {
          name: "deleteEntry",
          data: {
            ...deleteEntryDraft,
            habitId: habitBId,
            requestKey: randomUUID(),
          },
        },
      ];
      const crossResults = await Promise.all(
        crossParticipantCases.map(async ({ name, data, expectedBody }) => ({
          name,
          expectedBody,
          response: await callServerFn(name, { cookie: cookieB, data }),
        }))
      );
      for (const { name, expectedBody, response } of crossResults) {
        expect(response.status, `cross-participant ${name}`).toBe(404);
        if (expectedBody !== undefined) {
          expect(response.body).toEqual(expectedBody);
        }
      }
      const missingHistory = await callServerFn("getHistory", {
        cookie: cookieB,
        data: { habitId: "nonexistent-habit-id" },
      });
      const missingReport = await callServerFn("getReport", {
        cookie: cookieB,
        data: { habitId: "nonexistent-habit-id", windowDays: 7 },
      });
      expect(missingHistory.status).toBe(404);
      expect(missingHistory.body).toEqual({ result: null });
      expect(missingReport.status).toBe(404);
      expect(missingReport.body).toEqual({ result: null });

      const [crossHistoryPage, crossReportPage] = await Promise.all([
        fetch(`${origin}/habits/${habitAId}/history`, {
          headers: { cookie: cookieB },
        }),
        fetch(`${origin}/reports?habitId=${habitAId}`, {
          headers: { cookie: cookieB },
        }),
      ]);
      expect(crossHistoryPage.status).toBe(404);
      expect(await crossHistoryPage.text()).not.toContain("37 minutes");
      expect(crossReportPage.status).toBe(404);
      expect(await crossReportPage.text()).not.toContain(
        "Matrix Private Study"
      );

      // 4. Cross-origin, missing-origin, Fetch Metadata, and GET-to-POST protections on every POST boundary.
      const postOperations: {
        name: ServerFunctionName;
        cookie: string;
        data: unknown;
      }[] = [
        { name: "createTemplate", cookie: cookieM, data: templateEditDraft },
        { name: "updateTemplate", cookie: cookieM, data: templateEditDraft },
        {
          name: "archiveTemplate",
          cookie: cookieM,
          data: templateArchiveDraft,
        },
        { name: "createHabit", cookie: cookieA, data: habitCreateDraft },
        { name: "reviseGoal", cookie: cookieA, data: goalReviseDraft },
        { name: "archiveHabit", cookie: cookieA, data: archiveHabitDraft },
        { name: "setReminder", cookie: cookieA, data: reminderDraft },
        { name: "createEntry", cookie: cookieA, data: createEntryDraft },
        { name: "updateEntry", cookie: cookieA, data: updateEntryDraft },
        { name: "deleteEntry", cookie: cookieA, data: deleteEntryDraft },
      ];
      for (const { name, cookie, data } of postOperations) {
        const [missingOrigin, evilOrigin, crossSite, wrongMethod] =
          await Promise.all([
            callServerFn(name, { cookie, data, omitOrigin: true }),
            callServerFn(name, {
              cookie,
              data,
              headers: { origin: "https://evil.example" },
            }),
            callServerFn(name, {
              cookie,
              data,
              headers: { "sec-fetch-site": "cross-site" },
            }),
            callServerFn(name, { method: "GET", cookie, data }),
          ]);
        expect(missingOrigin.status, `${name} missing origin`).toBe(403);
        expect(evilOrigin.status, `${name} evil origin`).toBe(403);
        expect(crossSite.status, `${name} cross-site`).toBe(403);
        expect(
          wrongMethod.status,
          `${name} wrong method`
        ).toBeGreaterThanOrEqual(400);
      }

      const [signOutEvil, signOutCrossSite] = await Promise.all([
        fetch(`${origin}/api/auth/sign-out`, {
          method: "POST",
          headers: {
            cookie: cookieA,
            origin: "https://evil.example",
            "content-type": "application/json",
          },
          body: "{}",
        }),
        fetch(`${origin}/api/auth/sign-out`, {
          method: "POST",
          headers: {
            cookie: cookieA,
            origin,
            "sec-fetch-site": "cross-site",
            "content-type": "application/json",
          },
          body: "{}",
        }),
      ]);
      expect(signOutEvil.status).toBe(403);
      expect(signOutCrossSite.status).toBe(403);

      // 5. Session revocation via sign-out rejects subsequent reads and writes immediately.
      const signOutA = await fetch(`${origin}/api/auth/sign-out`, {
        method: "POST",
        headers: {
          cookie: cookieA,
          origin,
          "content-type": "application/json",
        },
        body: "{}",
      });
      expect(signOutA.status).toBe(200);
      expect(
        await callServerFn("getIdentity", { cookie: cookieA })
      ).toMatchObject({ status: 200, body: { result: null } });
      for (const name of [
        "listTemplates",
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
      ] as const) {
        const payloadByFn: Partial<Record<ServerFunctionName, unknown>> = {
          createHabit: habitCreateDraft,
          reviseGoal: goalReviseDraft,
          archiveHabit: archiveHabitDraft,
          setReminder: reminderDraft,
          getHistory: { habitId: habitAId },
          getReport: { habitId: habitAId, windowDays: 7 },
          createEntry: createEntryDraft,
          updateEntry: updateEntryDraft,
          deleteEntry: deleteEntryDraft,
        };
        const response = await callServerFn(name, {
          cookie: cookieA,
          data: payloadByFn[name],
        });
        expect(response.status, `revoked participant ${name}`).toBe(401);
      }
      const [revokedHistoryPage, revokedReportPage] = await Promise.all([
        fetch(`${origin}/habits/${habitAId}/history`, {
          headers: { cookie: cookieA },
        }),
        fetch(`${origin}/reports?habitId=${habitAId}`, {
          headers: { cookie: cookieA },
        }),
      ]);
      expect(revokedHistoryPage.status).toBe(401);
      expect(revokedReportPage.status).toBe(401);

      const signOutM = await fetch(`${origin}/api/auth/sign-out`, {
        method: "POST",
        headers: {
          cookie: cookieM,
          origin,
          "content-type": "application/json",
        },
        body: "{}",
      });
      expect(signOutM.status).toBe(200);
      for (const [name, data] of [
        ["createTemplate", templateEditDraft],
        ["updateTemplate", templateEditDraft],
        ["archiveTemplate", templateArchiveDraft],
      ] as const) {
        const response = await callServerFn(name, { cookie: cookieM, data });
        expect(response.status, `revoked manager ${name}`).toBe(401);
      }

      // 6. Disabled Better Auth endpoints return 404.
      for (const path of [
        "/api/auth/sign-up/email",
        "/api/auth/forget-password",
        "/api/auth/request-password-reset",
        "/api/auth/change-password",
        "/api/auth/update-user",
        "/api/auth/delete-user",
      ]) {
        const disabled = await fetch(`${origin}${path}`, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: "{}",
        });
        expect(disabled.status, `disabled ${path}`).toBe(404);
      }

      // 7. Verify Participant A's records and Manager's templates remained completely untouched.
      const templateRows = await pool.query(
        "SELECT name, version, archived_at FROM activity_template WHERE id = $1",
        [templateOneId]
      );
      expect(templateRows.rows).toEqual([
        { name: "Matrix Private Study", version: 1, archived_at: null },
      ]);
      const habitRows = await pool.query(
        "SELECT archived_from, reminder_time, version FROM habit WHERE id = $1",
        [habitAId]
      );
      expect(habitRows.rows).toEqual([
        { archived_from: null, reminder_time: null, version: 1 },
      ]);
      const entryRows = await pool.query(
        "SELECT amount, version FROM activity_entry WHERE habit_id = $1",
        [habitAId]
      );
      expect(entryRows.rows).toEqual([{ amount: 37, version: 1 }]);
      const receiptRows = await pool.query(
        "SELECT count(*)::int AS count FROM mutation_receipt WHERE actor_id <> $1",
        [participantAId]
      );
      expect(receiptRows.rows).toEqual([{ count: 0 }]);

      // 8. Retained login throttling rejects the 11th sign-in within 60 seconds.
      await pool.query('TRUNCATE "rateLimit"');
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const loginAttempt = await fetch(`${origin}/api/auth/sign-in/email`, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({
            email: "matrix-a@example.test",
            password: "wrong-password-for-throttle",
          }),
        });
        expect(loginAttempt.status).toBe(401);
      }
      const throttledAttempt = await fetch(`${origin}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({
          email: "matrix-a@example.test",
          password,
        }),
      });
      expect(throttledAttempt.status).toBe(429);
    } finally {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {
          child.kill("SIGTERM");
        }
      }
      await stopped;
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // Process group already exited.
        }
      }
    }
  }
);
