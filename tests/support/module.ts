import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ModuleDatabaseExecutor } from "@ekklesia/module-database";
import {
  ANONYMOUS_PRINCIPAL,
  createModuleAuthorizationRecorder,
  type ModuleConfiguration,
  type ModuleRouteDefinitionInput,
  type ModuleRuntimeContext,
  type ModuleStorage,
  parseModuleManifest,
} from "@ekklesia/module-sdk";
import moduleRuntime from "../../src/server/index.js";
import { createTestStorage } from "./storage.js";

export type Role = "reader" | "writer" | "publisher" | "stranger";

const HELD: Readonly<Record<Role, string | undefined>> = {
  publisher: "announcements.publish",
  reader: "announcements.read",
  stranger: undefined,
  writer: "announcements.write",
};

export interface Answer<Body> {
  readonly status: number;
  readonly body: Body;
}

/** Sends a request to the module as someone with one of its permissions. A body is sent as JSON, or as
 * it is when it is a file's bytes. */
export type Send = <Body>(
  role: Role,
  method: ModuleRouteDefinitionInput["method"],
  path: string,
  body?: unknown,
) => Promise<Answer<Body>>;

export async function readManifest() {
  return parseModuleManifest(
    JSON.parse(
      await readFile(path.join(import.meta.dirname, "../../ekklesia.module.json"), "utf8"),
    ) as unknown,
  );
}

export function configuration(values: Readonly<Record<string, string>>): ModuleConfiguration {
  const read = (key: string) => values[key];
  return Object.freeze({
    get: read,
    getBoolean: () => undefined,
    getEnum: read,
    getInteger: () => undefined,
    getSecret: () => undefined,
    getString: read,
    getUrl: () => undefined,
    has: (key: string) => key in values,
    keys: () => Object.keys(values),
  });
}

export async function registeredRoutes(): Promise<
  readonly ModuleRouteDefinitionInput<ModuleDatabaseExecutor>[]
> {
  const routes: ModuleRouteDefinitionInput<ModuleDatabaseExecutor>[] = [];
  await moduleRuntime.register?.({
    capabilities: { provide: () => undefined, resolve: () => undefined },
    config: configuration({}),
    http: { route: (definition) => routes.push(definition) },
    moduleId: moduleRuntime.id,
    realtime: { channel: () => undefined },
  });
  return routes;
}

/**
 * The module's registered runtime, answering requests as Ekklesia would have it answer: the route is
 * found by its pattern, and the permission it names is checked, with what the manifest says each
 * permission includes, before its handler runs.
 */
export async function startModule(
  database: ModuleDatabaseExecutor,
  settings: Readonly<Record<string, string>> = {},
  storage: ModuleStorage = createTestStorage(["pictures"]),
  /** What other modules provide, by capability. */
  provided: Readonly<Record<string, unknown>> = {},
): Promise<Send> {
  const [manifest, routes] = await Promise.all([readManifest(), registeredRoutes()]);
  const includes = new Map(
    manifest.permissions.map((permission) => [
      permission.id as string,
      "implies" in permission ? permission.implies : [],
    ]),
  );
  const holdings = (role: Role): Record<string, "all"> => {
    const held: Record<string, "all"> = {};
    const add = (permission: string) => {
      held[permission] = "all";
      includes.get(permission)?.forEach(add);
    };
    const permission = HELD[role];
    if (permission !== undefined) {
      add(permission);
    }
    return held;
  };

  await moduleRuntime.stop?.(runtimeContext(database, settings, storage, provided));
  await moduleRuntime.start?.(runtimeContext(database, settings, storage, provided));

  return async (role, method, address, body) => {
    const url = new URL(address, "http://module.invalid");
    const segments = url.pathname.split("/");
    const found = routes
      .filter((route) => route.method === method)
      .map((route) => ({ params: matchPath(route.path.split("/"), segments), route }))
      .find((candidate) => candidate.params !== undefined);
    if (found?.params === undefined) {
      throw new Error(`Announcements has no route for ${method} ${address}.`);
    }
    const held = holdings(role);
    if (!(found.route.permission in held)) {
      return { body: undefined as never, status: 403 };
    }
    const bytes =
      body === undefined
        ? undefined
        : body instanceof Uint8Array
          ? new Uint8Array(body)
          : new TextEncoder().encode(JSON.stringify(body));
    if ((bytes?.length ?? 0) > found.route.maxBodyBytes) {
      return { body: undefined as never, status: 413 };
    }
    const response = await found.route.handler(
      new Request(url, { method, ...(bytes === undefined ? {} : { body: bytes }) }),
      {
        authorization: createModuleAuthorizationRecorder(held).authorization,
        config: configuration(settings),
        moduleId: moduleRuntime.id,
        params: found.params,
        principal: ANONYMOUS_PRINCIPAL,
        realtime: { publish: () => undefined },
        services: { database },
        storage,
      },
    );
    return { body: (await response.json()) as never, status: response.status };
  };
}

/** What the module's `start` and `stop` are given. */
function runtimeContext(
  database: ModuleDatabaseExecutor,
  settings: Readonly<Record<string, string>>,
  storage: ModuleStorage,
  provided: Readonly<Record<string, unknown>>,
): ModuleRuntimeContext {
  return {
    capabilities: {
      resolve: (id) =>
        id in provided
          ? { id, implementation: provided[id], moduleId: "signage", version: "1.0.0" }
          : undefined,
    },
    config: configuration(settings),
    moduleId: moduleRuntime.id,
    realtime: { publish: () => undefined },
    services: { database },
    storage,
  };
}

function matchPath(
  pattern: readonly string[],
  segments: readonly string[],
): Record<string, string> | undefined {
  if (pattern.length !== segments.length) {
    return undefined;
  }
  const params: Record<string, string> = {};
  for (const [index, part] of pattern.entries()) {
    const segment = segments[index] ?? "";
    if (part.startsWith(":")) {
      params[part.slice(1)] = decodeURIComponent(segment);
    } else if (part !== segment) {
      return undefined;
    }
  }
  return params;
}
