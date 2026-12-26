import { readFile } from "node:fs/promises";
import { parseDrizzleMigrationJournal, parseModuleMigrationPolicy } from "@ekklesia/module-sdk";
import { describe, expect, it } from "vitest";
import { DEFAULT_TIME_ZONE } from "../src/server/settings.js";
import { readManifest, registeredRoutes } from "./support/module.js";

async function readJson(relative: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(`../${relative}`, import.meta.url), "utf8")) as unknown;
}

describe("the manifest", () => {
  it("has three levels, each including the one before it", async () => {
    const { permissions } = await readManifest();
    expect(
      permissions.map((permission) => [
        permission.id,
        "implies" in permission ? permission.implies : [],
      ]),
    ).toEqual([
      ["announcements.read", []],
      ["announcements.write", ["announcements.read"]],
      ["announcements.publish", ["announcements.write"]],
    ]);
    // Nobody has any of them until a church gives it to them.
    expect(new Set(permissions.map((permission) => permission.baseline))).toEqual(
      new Set(["restricted"]),
    );
  });

  it("guards every route with a permission it declares, and reads a body only where one is sent", async () => {
    const [{ permissions }, routes] = await Promise.all([readManifest(), registeredRoutes()]);
    const declared = permissions.map((permission) => permission.id as string);
    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) {
      expect(declared).toContain(route.permission);
      if (route.method === "GET") {
        expect(route.maxBodyBytes).toBe(0);
        expect(route.permission).toBe("announcements.read");
      } else {
        expect(route.permission).not.toBe("announcements.read");
      }
    }
  });

  it("offers the time zone the module falls back to", async () => {
    const { configuration } = await readManifest();
    expect(configuration.map((entry) => entry.key)).toEqual(["timezone"]);
    expect(configuration[0]).toMatchObject({ default: DEFAULT_TIME_ZONE });
  });
});

describe("the migrations", () => {
  it("each have their entry in the policy Ekklesia reads", async () => {
    const journal = parseDrizzleMigrationJournal(await readJson("drizzle/meta/_journal.json"));
    const policy = parseModuleMigrationPolicy(await readJson("drizzle/meta/_ekklesia.json"));
    expect(policy.entries.map((entry) => entry.tag)).toEqual(
      journal.entries.map((entry) => entry.tag),
    );
  });
});
