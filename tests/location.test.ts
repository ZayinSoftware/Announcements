import { moduleManifestNavigation } from "@ekklesia/module-sdk";
import { describe, expect, it } from "vitest";
import { newId } from "../src/ui/api.js";
import {
  announcementPath,
  createLocalNavigation,
  LIST_PATH,
  newAnnouncementPath,
  screenAt,
  WRITE_PATH,
} from "../src/ui/location.js";
import { readManifest } from "./support/module.js";

describe("the module's addresses", () => {
  it("lead to the screens they name", () => {
    const id = newId();
    expect(screenAt(LIST_PATH)).toEqual({ kind: "list" });
    expect(screenAt(WRITE_PATH)).toEqual({ kind: "write" });
    expect(screenAt(announcementPath(id))).toEqual({ id, isNew: false, kind: "announcement" });
    expect(screenAt(newAnnouncementPath(id))).toEqual({ id, isNew: true, kind: "announcement" });
    expect(screenAt("items/42")).toEqual({ kind: "list" });
  });

  it("all lie on the page the manifest declares, because the host opens no others", async () => {
    const { pages } = moduleManifestNavigation(await readManifest());
    expect(pages.map((page) => page.path)).toEqual([WRITE_PATH]);
    for (const path of [announcementPath(newId()), newAnnouncementPath(newId())]) {
      expect(path.startsWith(`${WRITE_PATH}/`)).toBe(true);
    }
  });

  it("work the same in a host that has none to give", () => {
    const navigation = createLocalNavigation();
    const seen: string[] = [];
    const stop = navigation.subscribe(() => seen.push(navigation.location().path));
    navigation.navigate("items/one");
    navigation.link(LIST_PATH).onClick({ preventDefault: () => {} } as never);
    stop();
    navigation.navigate("items/two");
    expect(seen).toEqual(["items/one", LIST_PATH]);
  });
});
