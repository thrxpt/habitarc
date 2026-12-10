/* eslint-disable promise/avoid-new -- Bridge Node socket binding for ephemeral test ports. */
import type { ChildProcess } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import nodePath from "node:path";

import { defaultSerovalDeserializerPlugins } from "@tanstack/react-router/ssr/server";
import { fromCrossJSON, toJSONAsync } from "seroval";
import type { SerovalNode } from "seroval";

export const SERVER_FUNCTIONS = [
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

export type ServerFunctionName = (typeof SERVER_FUNCTIONS)[number];

export const SERVER_FUNCTION_METHODS: Record<
  ServerFunctionName,
  "GET" | "POST"
> = {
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

export interface ServerFnCallOptions {
  method?: "GET" | "POST";
  data?: unknown;
  cookie?: string;
  ip?: string;
  headers?: Record<string, string>;
  omitOrigin?: boolean;
}

export interface ServerFnCallResult {
  status: number;
  headers: Headers;
  body: unknown;
  elapsedMs: number;
}

export interface ServerFnEndpoint {
  baseURL: string;
  trustedOrigin: string;
  ids: ReadonlyMap<ServerFunctionName, string>;
}

export const allocatePort = async (): Promise<number> =>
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

export const cookieFrom = (response: Response): string =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");

export const readAt = (root: unknown, path: readonly string[]): unknown => {
  let current: unknown = root;
  for (const segment of path) {
    if (typeof current !== "object" || current === null) {
      throw new TypeError(`Expected object while reading ${path.join(".")}`);
    }
    current = Object.getOwnPropertyDescriptor(current, segment)?.value;
  }
  return current;
};

export const readStringAt = (
  root: unknown,
  path: readonly string[]
): string => {
  const value = readAt(root, path);
  if (typeof value !== "string") {
    throw new TypeError(`Expected string at ${path.join(".")}`);
  }
  return value;
};

const assertCompleteServerFnIds = (
  ids: Map<ServerFunctionName, string>,
  sourceLabel: string
) => {
  for (const expected of SERVER_FUNCTIONS) {
    if (!ids.has(expected)) {
      throw new Error(
        `Missing compiled server function ID for ${expected} in ${sourceLabel}.`
      );
    }
  }
  if (new Set(ids.values()).size !== SERVER_FUNCTIONS.length) {
    throw new Error(
      `Duplicate compiled server function IDs in ${sourceLabel}.`
    );
  }
};

const DEV_SERVER_FN_PATTERNS: Record<ServerFunctionName, RegExp> = {
  getIdentity: /\bgetIdentity\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  getWorkspace: /\bgetWorkspace\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  listTemplates: /\blistTemplates\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  createTemplate:
    /\bcreateTemplate\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  updateTemplate:
    /\bupdateTemplate\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  archiveTemplate:
    /\barchiveTemplate\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  listHabits: /\blistHabits\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  createHabit: /\bcreateHabit\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  reviseGoal: /\breviseGoal\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  archiveHabit: /\barchiveHabit\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  setReminder: /\bsetReminder\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  getToday: /\bgetToday\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  getTrackingWorkspace:
    /\bgetTrackingWorkspace\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  getHistory: /\bgetHistory\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  getReport: /\bgetReport\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  createEntry: /\bcreateEntry\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  updateEntry: /\bupdateEntry\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
  deleteEntry: /\bdeleteEntry\b[\s\S]*?createClientRpc\("(?<id>[^"]+)"\)/u,
};

const PROD_SERVER_RPC_PATTERN =
  /createServerRpc\(\{\s*id:\s*"(?<id>[^"]+)",\s*name:\s*"(?<name>[^"]+)",\s*filename:\s*"src\/server\/functions\.ts"\s*\}/gu;

export const loadDevServerFunctionIds = async (
  origin: string
): Promise<Map<ServerFunctionName, string>> => {
  const module = await fetch(`${origin}/src/server/functions.ts`);
  if (!module.ok) {
    throw new Error("Could not load compiled server functions.");
  }
  const source = await module.text();
  const ids = new Map<ServerFunctionName, string>();
  for (const name of SERVER_FUNCTIONS) {
    const id = DEV_SERVER_FN_PATTERNS[name].exec(source)?.groups?.id;
    if (id !== undefined && id.length > 0) {
      ids.set(name, id);
    }
  }
  assertCompleteServerFnIds(ids, `${origin}/src/server/functions.ts`);
  return ids;
};

const collectJsFiles = async (directory: string): Promise<string[]> => {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const fullPath = nodePath.join(directory, entry.name);
      if (entry.isDirectory()) {
        return await collectJsFiles(fullPath);
      }
      return entry.name.endsWith(".js") ? [fullPath] : [];
    })
  );
  return nested.flat();
};

export const loadProductionServerFunctionIds = async (
  distServerDir = "dist/server"
): Promise<Map<ServerFunctionName, string>> => {
  const files = await collectJsFiles(distServerDir);
  const ids = new Map<ServerFunctionName, string>();
  const fileContents = await Promise.all(
    files.map(async (file) => await readFile(file, "utf-8"))
  );
  for (const contents of fileContents) {
    for (const match of contents.matchAll(PROD_SERVER_RPC_PATTERN)) {
      const matchedName = match.groups?.name;
      const id = match.groups?.id;
      const fnName = SERVER_FUNCTIONS.find((name) => name === matchedName);
      if (fnName !== undefined && id !== undefined && id.length > 0) {
        ids.set(fnName, id);
      }
    }
  }
  assertCompleteServerFnIds(ids, distServerDir);
  return ids;
};

export const stopChildProcessGroup = async (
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
    child.kill("SIGKILL");
  }
};

export const invokeServerFn = async (
  endpoint: ServerFnEndpoint,
  name: ServerFunctionName,
  options: ServerFnCallOptions = {}
): Promise<ServerFnCallResult> => {
  const id = endpoint.ids.get(name);
  if (id === undefined) {
    throw new Error(`Unknown server function: ${name}`);
  }
  const method = options.method ?? SERVER_FUNCTION_METHODS[name];
  const url = new URL(`/_serverFn/${id}`, endpoint.baseURL);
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
    if (options.omitOrigin !== true) {
      headers.origin = endpoint.trustedOrigin;
    }
    body = JSON.stringify(
      await toJSONAsync(
        options.data === undefined ? {} : { data: options.data }
      )
    );
  }
  if (options.headers !== undefined) {
    Object.assign(headers, options.headers);
  }

  const start = performance.now();
  const response = await fetch(url, { method, headers, body });
  const text = await response.text();
  const elapsedMs = performance.now() - start;
  let parsed: unknown = text;
  try {
    const serialized: unknown = JSON.parse(text);
    // eslint-disable-next-line typescript/no-unsafe-type-assertion -- Compiled server functions return Seroval nodes; fromCrossJSON decodes them.
    parsed = fromCrossJSON(serialized as SerovalNode, {
      refs: new Map(),
      plugins: defaultSerovalDeserializerPlugins,
    });
  } catch {
    parsed = text;
  }
  return {
    status: response.status,
    headers: response.headers,
    body: parsed,
    elapsedMs,
  };
};
