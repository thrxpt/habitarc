/* eslint-disable no-await-in-loop, promise/avoid-new -- Ordered HTTP matrix checks and child-process lifecycle management. */
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";

import { Pool } from "pg";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";

import {
  allocatePort,
  cookieFrom,
  invokeServerFn,
  loadDevServerFunctionIds,
  readStringAt,
} from "../scripts/server-fn-client";
import type {
  ServerFnEndpoint,
  ServerFunctionName,
} from "../scripts/server-fn-client";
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

const SIGN_IN_THROTTLE_LIMIT = 10;

interface MatrixFixtures {
  cookieA: string;
  cookieB: string;
  cookieM: string;
  participantAId: string;
  templateOneId: string;
  templateThreeId: string;
  habitAId: string;
  habitBId: string;
  entryAId: string;
  accountDate: string;
  tomorrowDate: string;
  payloads: {
    templateEdit: Record<string, unknown>;
    templateArchive: Record<string, unknown>;
    habitCreate: Record<string, unknown>;
    goalRevise: Record<string, unknown>;
    archiveHabit: Record<string, unknown>;
    reminder: Record<string, unknown>;
    createEntry: Record<string, unknown>;
    updateEntry: Record<string, unknown>;
    deleteEntry: Record<string, unknown>;
  };
}

const signIn = async (origin: string, email: string): Promise<string> => {
  const response = await fetch(`${origin}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  expect(response.status).toBe(200);
  return cookieFrom(response);
};

const seedMatrixFixtures = async (
  endpoint: ServerFnEndpoint
): Promise<MatrixFixtures> => {
  const [cookieA, cookieB, cookieM] = await Promise.all([
    signIn(endpoint.baseURL, "matrix-a@example.test"),
    signIn(endpoint.baseURL, "matrix-b@example.test"),
    signIn(endpoint.baseURL, "matrix-m@example.test"),
  ]);

  const identityA = await invokeServerFn(endpoint, "getIdentity", {
    cookie: cookieA,
  });
  const participantAId = readStringAt(identityA.body, ["result", "id"]);

  const [t1, t2, t3] = await Promise.all([
    invokeServerFn(endpoint, "createTemplate", {
      cookie: cookieM,
      data: {
        name: "Matrix Private Study",
        description: "Manager template for access matrix",
        unit: "minutes",
        entryMinimum: 5,
        entryMaximum: 45,
      },
    }),
    invokeServerFn(endpoint, "createTemplate", {
      cookie: cookieM,
      data: {
        name: "Matrix Separate Study",
        description: "Second template",
        unit: "minutes",
        entryMinimum: 5,
        entryMaximum: 45,
      },
    }),
    invokeServerFn(endpoint, "createTemplate", {
      cookie: cookieM,
      data: {
        name: "Matrix Unused Template",
        description: "For spoofed owner test",
        unit: "counts",
        entryMinimum: 1,
        entryMaximum: 50,
      },
    }),
  ]);
  expect([t1.status, t2.status, t3.status]).toEqual([200, 200, 200]);

  const templateOneId = readStringAt(t1.body, ["result", "id"]);
  const templateTwoId = readStringAt(t2.body, ["result", "id"]);
  const templateThreeId = readStringAt(t3.body, ["result", "id"]);

  const [habitARes, habitBRes, todayARes] = await Promise.all([
    invokeServerFn(endpoint, "createHabit", {
      cookie: cookieA,
      data: {
        templateId: templateOneId,
        templateVersion: 1,
        dailyTarget: 60,
        weekdays: [1, 2, 3, 4, 5, 6, 7],
      },
    }),
    invokeServerFn(endpoint, "createHabit", {
      cookie: cookieB,
      data: {
        templateId: templateTwoId,
        templateVersion: 1,
        dailyTarget: 40,
        weekdays: [1, 2, 3, 4, 5, 6, 7],
      },
    }),
    invokeServerFn(endpoint, "getToday", { cookie: cookieA }),
  ]);
  expect([habitARes.status, habitBRes.status, todayARes.status]).toEqual([
    200, 200, 200,
  ]);

  const habitAId = readStringAt(habitARes.body, ["result", "habit", "id"]);
  const habitBId = readStringAt(habitBRes.body, ["result", "habit", "id"]);
  const accountDate = readStringAt(todayARes.body, ["result", "accountDate"]);
  const tomorrowDate = addCalendarDays(accountDate, 1);

  const entryARes = await invokeServerFn(endpoint, "createEntry", {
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

  return {
    cookieA,
    cookieB,
    cookieM,
    participantAId,
    templateOneId,
    templateThreeId,
    habitAId,
    habitBId,
    entryAId,
    accountDate,
    tomorrowDate,
    payloads: {
      templateEdit: {
        templateId: templateOneId,
        templateVersion: 1,
        name: "Tampered Template",
        description: "Unauthorized edit",
        unit: "minutes",
        entryMinimum: 5,
        entryMaximum: 45,
      },
      templateArchive: {
        templateId: templateOneId,
        templateVersion: 1,
      },
      habitCreate: {
        templateId: templateOneId,
        templateVersion: 1,
        dailyTarget: 30,
        weekdays: [1],
      },
      goalRevise: {
        habitId: habitAId,
        expectedVersion: 1,
        effectiveFrom: tomorrowDate,
        dailyTarget: 30,
        weekdays: [1],
        requestKey: randomUUID(),
      },
      archiveHabit: {
        habitId: habitAId,
        expectedVersion: 1,
        archivedFrom: tomorrowDate,
        requestKey: randomUUID(),
      },
      reminder: {
        habitId: habitAId,
        expectedVersion: 1,
        reminderTime: "18:00",
        requestKey: randomUUID(),
      },
      createEntry: {
        habitId: habitAId,
        activityDate: accountDate,
        amount: 20,
        requestKey: randomUUID(),
      },
      updateEntry: {
        habitId: habitAId,
        entryId: entryAId,
        expectedVersion: 1,
        activityDate: accountDate,
        amount: 22,
        requestKey: randomUUID(),
      },
      deleteEntry: {
        habitId: habitAId,
        entryId: entryAId,
        expectedVersion: 1,
        requestKey: randomUUID(),
      },
    },
  };
};

const verifyAnonymousAccess = async (
  endpoint: ServerFnEndpoint,
  fx: MatrixFixtures
) => {
  expect(await invokeServerFn(endpoint, "getIdentity")).toMatchObject({
    status: 200,
    body: { result: null },
  });
  const cases: {
    name: Exclude<ServerFunctionName, "getIdentity">;
    data?: unknown;
    expectedBody?: unknown;
  }[] = [
    { name: "getWorkspace", data: "participant" },
    { name: "listTemplates" },
    { name: "createTemplate", data: fx.payloads.templateEdit },
    { name: "updateTemplate", data: fx.payloads.templateEdit },
    { name: "archiveTemplate", data: fx.payloads.templateArchive },
    { name: "listHabits" },
    { name: "createHabit", data: fx.payloads.habitCreate },
    { name: "reviseGoal", data: fx.payloads.goalRevise },
    { name: "archiveHabit", data: fx.payloads.archiveHabit },
    { name: "setReminder", data: fx.payloads.reminder },
    { name: "getToday" },
    { name: "getTrackingWorkspace" },
    {
      name: "getHistory",
      data: { habitId: fx.habitAId },
      expectedBody: { result: null },
    },
    {
      name: "getReport",
      data: { habitId: fx.habitAId, windowDays: 7 },
      expectedBody: { result: null },
    },
    { name: "createEntry", data: fx.payloads.createEntry },
    { name: "updateEntry", data: fx.payloads.updateEntry },
    { name: "deleteEntry", data: fx.payloads.deleteEntry },
  ];
  const results = await Promise.all(
    cases.map(async ({ name, data, expectedBody }) => ({
      name,
      expectedBody,
      response: await invokeServerFn(endpoint, name, { data }),
    }))
  );
  for (const { name, expectedBody, response } of results) {
    expect(response.status, `anonymous ${name}`).toBe(401);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    if (expectedBody !== undefined) {
      expect(response.body).toEqual(expectedBody);
    }
  }

  const [home, historyPage, reportPage, reportBare, bareReportFn] =
    await Promise.all([
      fetch(endpoint.baseURL),
      fetch(`${endpoint.baseURL}/habits/${fx.habitAId}/history`),
      fetch(`${endpoint.baseURL}/reports?habitId=${fx.habitAId}`),
      fetch(`${endpoint.baseURL}/reports`),
      invokeServerFn(endpoint, "getReport", { data: {} }),
    ]);
  expect(home.status).toBe(200);
  expect(home.headers.get("cache-control")).toContain("no-store");
  expect(home.headers.get("x-content-type-options")).toBe("nosniff");
  const homeHtml = await home.text();
  expect(homeHtml).toContain("Sign in to Habitarc");
  expect(homeHtml).not.toContain(fx.habitAId);
  expect(homeHtml).not.toContain("Matrix Private Study");

  expect(historyPage.status).toBe(401);
  expect(await historyPage.text()).not.toContain("37 minutes");
  expect(reportPage.status).toBe(401);
  expect(await reportPage.text()).not.toContain("Matrix Private Study");
  expect(reportBare.status).toBe(401);
  expect(bareReportFn.status).toBe(401);
  expect(bareReportFn.body).toEqual({ result: null });
};

const verifyWrongRoleAccess = async (
  endpoint: ServerFnEndpoint,
  fx: MatrixFixtures
) => {
  const participantCases: { name: ServerFunctionName; data?: unknown }[] = [
    { name: "getWorkspace", data: "program-manager" },
    { name: "createTemplate", data: fx.payloads.templateEdit },
    { name: "updateTemplate", data: fx.payloads.templateEdit },
    { name: "archiveTemplate", data: fx.payloads.templateArchive },
  ];
  const participantResults = await Promise.all(
    participantCases.map(async ({ name, data }) => ({
      name,
      response: await invokeServerFn(endpoint, name, {
        cookie: fx.cookieA,
        data,
      }),
    }))
  );
  for (const { name, response } of participantResults) {
    expect(response.status, `participant ${name}`).toBe(403);
  }

  const managerCases: {
    name: ServerFunctionName;
    data?: unknown;
    expectedBody?: unknown;
  }[] = [
    { name: "getWorkspace", data: "participant" },
    { name: "listHabits" },
    { name: "createHabit", data: fx.payloads.habitCreate },
    { name: "reviseGoal", data: fx.payloads.goalRevise },
    { name: "archiveHabit", data: fx.payloads.archiveHabit },
    { name: "setReminder", data: fx.payloads.reminder },
    { name: "getToday" },
    { name: "getTrackingWorkspace" },
    {
      name: "getHistory",
      data: { habitId: fx.habitAId },
      expectedBody: { result: null },
    },
    {
      name: "getReport",
      data: { habitId: fx.habitAId, windowDays: 7 },
      expectedBody: { result: null },
    },
    { name: "createEntry", data: fx.payloads.createEntry },
    { name: "updateEntry", data: fx.payloads.updateEntry },
    { name: "deleteEntry", data: fx.payloads.deleteEntry },
  ];
  const managerResults = await Promise.all(
    managerCases.map(async ({ name, data, expectedBody }) => ({
      name,
      expectedBody,
      response: await invokeServerFn(endpoint, name, {
        cookie: fx.cookieM,
        data,
      }),
    }))
  );
  for (const { name, expectedBody, response } of managerResults) {
    expect(response.status, `manager ${name}`).toBe(403);
    if (expectedBody !== undefined) {
      expect(response.body).toEqual(expectedBody);
    }
  }

  const [home, historyPage, reportPage, reportBare, bareReportFn] =
    await Promise.all([
      fetch(endpoint.baseURL, { headers: { cookie: fx.cookieM } }),
      fetch(`${endpoint.baseURL}/habits/${fx.habitAId}/history`, {
        headers: { cookie: fx.cookieM },
      }),
      fetch(`${endpoint.baseURL}/reports?habitId=${fx.habitAId}`, {
        headers: { cookie: fx.cookieM },
      }),
      fetch(`${endpoint.baseURL}/reports`, {
        headers: { cookie: fx.cookieM },
      }),
      invokeServerFn(endpoint, "getReport", { cookie: fx.cookieM, data: {} }),
    ]);
  expect(home.status).toBe(200);
  expect(home.headers.get("cache-control")).toContain("no-store");
  expect(home.headers.get("x-content-type-options")).toBe("nosniff");
  const homeHtml = await home.text();
  expect(homeHtml).toContain("Activity Templates");
  expect(homeHtml).not.toContain(fx.habitAId);
  expect(homeHtml).not.toContain("37 minutes");
  expect(historyPage.status).toBe(403);
  expect(await historyPage.text()).not.toContain("37 minutes");
  expect(reportPage.status).toBe(403);
  expect(await reportPage.text()).not.toContain("Matrix Private Study");
  expect(reportBare.status).toBe(403);
  expect(bareReportFn.status).toBe(403);
  expect(bareReportFn.body).toEqual({ result: null });
};

const verifyCrossParticipantIsolation = async (
  endpoint: ServerFnEndpoint,
  fx: MatrixFixtures
) => {
  const [habitsB, todayB, trackingB, homeB] = await Promise.all([
    invokeServerFn(endpoint, "listHabits", { cookie: fx.cookieB }),
    invokeServerFn(endpoint, "getToday", { cookie: fx.cookieB }),
    invokeServerFn(endpoint, "getTrackingWorkspace", { cookie: fx.cookieB }),
    fetch(endpoint.baseURL, { headers: { cookie: fx.cookieB } }),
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
    expect(serialized).not.toContain(fx.habitAId);
    expect(serialized).not.toContain(fx.entryAId);
    expect(serialized).not.toContain("37 minutes");
    expect(serialized).not.toContain("matrix-a@example.test");
  }

  const spoofedCreate = await invokeServerFn(endpoint, "createHabit", {
    cookie: fx.cookieB,
    data: {
      templateId: fx.templateThreeId,
      templateVersion: 1,
      dailyTarget: 20,
      weekdays: [1, 2],
      participantId: fx.participantAId,
    },
  });
  expect(spoofedCreate.status).toBe(200);
  const spoofedHabitId = readStringAt(spoofedCreate.body, [
    "result",
    "habit",
    "id",
  ]);
  const [habitsA, habitsBAfter] = await Promise.all([
    invokeServerFn(endpoint, "listHabits", { cookie: fx.cookieA }),
    invokeServerFn(endpoint, "listHabits", { cookie: fx.cookieB }),
  ]);
  expect(JSON.stringify(habitsA.body)).not.toContain(spoofedHabitId);
  expect(JSON.stringify(habitsBAfter.body)).toContain(spoofedHabitId);

  const crossCases: {
    name: ServerFunctionName;
    data: unknown;
    expectedBody?: unknown;
  }[] = [
    {
      name: "reviseGoal",
      data: { ...fx.payloads.goalRevise, requestKey: randomUUID() },
    },
    {
      name: "archiveHabit",
      data: { ...fx.payloads.archiveHabit, requestKey: randomUUID() },
    },
    {
      name: "setReminder",
      data: { ...fx.payloads.reminder, requestKey: randomUUID() },
    },
    {
      name: "getHistory",
      data: { habitId: fx.habitAId },
      expectedBody: { result: null },
    },
    {
      name: "getReport",
      data: { habitId: fx.habitAId, windowDays: 7 },
      expectedBody: { result: null },
    },
    {
      name: "createEntry",
      data: { ...fx.payloads.createEntry, requestKey: randomUUID() },
    },
    {
      name: "updateEntry",
      data: { ...fx.payloads.updateEntry, requestKey: randomUUID() },
    },
    {
      name: "updateEntry",
      data: {
        ...fx.payloads.updateEntry,
        habitId: fx.habitBId,
        requestKey: randomUUID(),
      },
    },
    {
      name: "deleteEntry",
      data: { ...fx.payloads.deleteEntry, requestKey: randomUUID() },
    },
    {
      name: "deleteEntry",
      data: {
        ...fx.payloads.deleteEntry,
        habitId: fx.habitBId,
        requestKey: randomUUID(),
      },
    },
  ];
  const crossResults = await Promise.all(
    crossCases.map(async ({ name, data, expectedBody }) => ({
      name,
      expectedBody,
      response: await invokeServerFn(endpoint, name, {
        cookie: fx.cookieB,
        data,
      }),
    }))
  );
  for (const { name, expectedBody, response } of crossResults) {
    expect(response.status, `cross-participant ${name}`).toBe(404);
    if (expectedBody !== undefined) {
      expect(response.body).toEqual(expectedBody);
    }
  }

  const [missingHistory, missingReport, crossHistoryPage, crossReportPage] =
    await Promise.all([
      invokeServerFn(endpoint, "getHistory", {
        cookie: fx.cookieB,
        data: { habitId: "nonexistent-habit-id" },
      }),
      invokeServerFn(endpoint, "getReport", {
        cookie: fx.cookieB,
        data: { habitId: "nonexistent-habit-id", windowDays: 7 },
      }),
      fetch(`${endpoint.baseURL}/habits/${fx.habitAId}/history`, {
        headers: { cookie: fx.cookieB },
      }),
      fetch(`${endpoint.baseURL}/reports?habitId=${fx.habitAId}`, {
        headers: { cookie: fx.cookieB },
      }),
    ]);
  expect(missingHistory.status).toBe(404);
  expect(missingHistory.body).toEqual({ result: null });
  expect(missingReport.status).toBe(404);
  expect(missingReport.body).toEqual({ result: null });
  expect(crossHistoryPage.status).toBe(404);
  expect(await crossHistoryPage.text()).not.toContain("37 minutes");
  expect(crossReportPage.status).toBe(404);
  expect(await crossReportPage.text()).not.toContain("Matrix Private Study");
};

const verifyOriginAndMethodProtections = async (
  endpoint: ServerFnEndpoint,
  fx: MatrixFixtures
) => {
  const postOperations: {
    name: ServerFunctionName;
    cookie: string;
    data: unknown;
  }[] = [
    {
      name: "createTemplate",
      cookie: fx.cookieM,
      data: fx.payloads.templateEdit,
    },
    {
      name: "updateTemplate",
      cookie: fx.cookieM,
      data: fx.payloads.templateEdit,
    },
    {
      name: "archiveTemplate",
      cookie: fx.cookieM,
      data: fx.payloads.templateArchive,
    },
    { name: "createHabit", cookie: fx.cookieA, data: fx.payloads.habitCreate },
    { name: "reviseGoal", cookie: fx.cookieA, data: fx.payloads.goalRevise },
    {
      name: "archiveHabit",
      cookie: fx.cookieA,
      data: fx.payloads.archiveHabit,
    },
    { name: "setReminder", cookie: fx.cookieA, data: fx.payloads.reminder },
    { name: "createEntry", cookie: fx.cookieA, data: fx.payloads.createEntry },
    { name: "updateEntry", cookie: fx.cookieA, data: fx.payloads.updateEntry },
    { name: "deleteEntry", cookie: fx.cookieA, data: fx.payloads.deleteEntry },
  ];
  for (const { name, cookie, data } of postOperations) {
    const [missingOrigin, evilOrigin, crossSite, wrongMethod] =
      await Promise.all([
        invokeServerFn(endpoint, name, { cookie, data, omitOrigin: true }),
        invokeServerFn(endpoint, name, {
          cookie,
          data,
          headers: { origin: "https://evil.example" },
        }),
        invokeServerFn(endpoint, name, {
          cookie,
          data,
          headers: { "sec-fetch-site": "cross-site" },
        }),
        invokeServerFn(endpoint, name, { method: "GET", cookie, data }),
      ]);
    expect(missingOrigin.status, `${name} missing origin`).toBe(403);
    expect(evilOrigin.status, `${name} evil origin`).toBe(403);
    expect(crossSite.status, `${name} cross-site`).toBe(403);
    expect(wrongMethod.status, `${name} wrong method`).toBeGreaterThanOrEqual(
      400
    );
  }

  for (const [label, path, cookie, body] of [
    ["sign-out", "/api/auth/sign-out", fx.cookieA, "{}"],
    [
      "sign-in",
      "/api/auth/sign-in/email",
      "",
      JSON.stringify({ email: "matrix-a@example.test", password }),
    ],
    ["get-session POST", "/api/auth/get-session", fx.cookieA, "{}"],
  ] as const) {
    const baseHeaders: Record<string, string> = {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
    };
    const [missingOrigin, evilOrigin, crossSite] = await Promise.all([
      fetch(`${endpoint.baseURL}${path}`, {
        method: "POST",
        headers: baseHeaders,
        body,
      }),
      fetch(`${endpoint.baseURL}${path}`, {
        method: "POST",
        headers: { ...baseHeaders, origin: "https://evil.example" },
        body,
      }),
      fetch(`${endpoint.baseURL}${path}`, {
        method: "POST",
        headers: {
          ...baseHeaders,
          origin: endpoint.baseURL,
          "sec-fetch-site": "cross-site",
        },
        body,
      }),
    ]);
    expect(missingOrigin.status, `${label} missing origin`).toBe(403);
    expect(evilOrigin.status, `${label} evil origin`).toBe(403);
    expect(crossSite.status, `${label} cross-site`).toBe(403);
  }
};

const verifyRevokedAndDisabledAuth = async (
  endpoint: ServerFnEndpoint,
  fx: MatrixFixtures
) => {
  const signOutA = await fetch(`${endpoint.baseURL}/api/auth/sign-out`, {
    method: "POST",
    headers: {
      cookie: fx.cookieA,
      origin: endpoint.baseURL,
      "content-type": "application/json",
    },
    body: "{}",
  });
  expect(signOutA.status).toBe(200);
  expect(
    await invokeServerFn(endpoint, "getIdentity", { cookie: fx.cookieA })
  ).toMatchObject({ status: 200, body: { result: null } });

  const participantPayloadByFn: Partial<Record<ServerFunctionName, unknown>> = {
    createHabit: fx.payloads.habitCreate,
    reviseGoal: fx.payloads.goalRevise,
    archiveHabit: fx.payloads.archiveHabit,
    setReminder: fx.payloads.reminder,
    getHistory: { habitId: fx.habitAId },
    getReport: { habitId: fx.habitAId, windowDays: 7 },
    createEntry: fx.payloads.createEntry,
    updateEntry: fx.payloads.updateEntry,
    deleteEntry: fx.payloads.deleteEntry,
  };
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
    const response = await invokeServerFn(endpoint, name, {
      cookie: fx.cookieA,
      data: participantPayloadByFn[name],
    });
    expect(response.status, `revoked participant ${name}`).toBe(401);
  }

  const [revokedHistoryPage, revokedReportPage, signOutM] = await Promise.all([
    fetch(`${endpoint.baseURL}/habits/${fx.habitAId}/history`, {
      headers: { cookie: fx.cookieA },
    }),
    fetch(`${endpoint.baseURL}/reports?habitId=${fx.habitAId}`, {
      headers: { cookie: fx.cookieA },
    }),
    fetch(`${endpoint.baseURL}/api/auth/sign-out`, {
      method: "POST",
      headers: {
        cookie: fx.cookieM,
        origin: endpoint.baseURL,
        "content-type": "application/json",
      },
      body: "{}",
    }),
  ]);
  expect(revokedHistoryPage.status).toBe(401);
  expect(revokedReportPage.status).toBe(401);
  expect(signOutM.status).toBe(200);

  for (const [name, data] of [
    ["createTemplate", fx.payloads.templateEdit],
    ["updateTemplate", fx.payloads.templateEdit],
    ["archiveTemplate", fx.payloads.templateArchive],
  ] as const) {
    const response = await invokeServerFn(endpoint, name, {
      cookie: fx.cookieM,
      data,
    });
    expect(response.status, `revoked manager ${name}`).toBe(401);
  }

  for (const path of [
    "/api/auth/sign-up/email",
    "/api/auth/forget-password",
    "/api/auth/request-password-reset",
    "/api/auth/change-password",
    "/api/auth/update-user",
    "/api/auth/delete-user",
  ]) {
    const disabled = await fetch(`${endpoint.baseURL}${path}`, {
      method: "POST",
      headers: {
        origin: endpoint.baseURL,
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(disabled.status, `disabled ${path}`).toBe(404);
  }
};

const verifyLoginThrottling = async (origin: string) => {
  await pool.query('TRUNCATE "rateLimit"');
  for (let attempt = 0; attempt < SIGN_IN_THROTTLE_LIMIT; attempt += 1) {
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

      const endpoint: ServerFnEndpoint = {
        baseURL: origin,
        trustedOrigin: origin,
        ids: await loadDevServerFunctionIds(origin),
      };
      const fx = await seedMatrixFixtures(endpoint);

      await verifyAnonymousAccess(endpoint, fx);
      await verifyWrongRoleAccess(endpoint, fx);
      await verifyCrossParticipantIsolation(endpoint, fx);
      await verifyOriginAndMethodProtections(endpoint, fx);
      await verifyRevokedAndDisabledAuth(endpoint, fx);

      const templateRows = await pool.query(
        "SELECT name, version, archived_at FROM activity_template WHERE id = $1",
        [fx.templateOneId]
      );
      expect(templateRows.rows).toEqual([
        { name: "Matrix Private Study", version: 1, archived_at: null },
      ]);
      const habitRows = await pool.query(
        "SELECT archived_from, reminder_time, version FROM habit WHERE id = $1",
        [fx.habitAId]
      );
      expect(habitRows.rows).toEqual([
        { archived_from: null, reminder_time: null, version: 1 },
      ]);
      const entryRows = await pool.query(
        "SELECT amount, version FROM activity_entry WHERE habit_id = $1",
        [fx.habitAId]
      );
      expect(entryRows.rows).toEqual([{ amount: 37, version: 1 }]);
      const receiptRows = await pool.query(
        "SELECT count(*)::int AS count FROM mutation_receipt WHERE actor_id <> $1",
        [fx.participantAId]
      );
      expect(receiptRows.rows).toEqual([{ count: 0 }]);

      await verifyLoginThrottling(origin);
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
