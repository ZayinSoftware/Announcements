import type {
  ModuleUiLinkClickEvent,
  ModuleUiLocation,
  ModuleUiNavigation,
} from "@ekklesia/module-ui-sdk";
import { useCallback, useSyncExternalStore } from "react";

/**
 * Where each screen lives, relative to the module's own root. The host owns the address bar and the
 * sidebar; this file only says which address shows what.
 *
 * The list is the root. `items` is the one page the manifest declares, and an announcement lies beneath
 * it, because the host opens nothing beneath a root (Ekklesia #340). On its own `items` starts a new
 * announcement, which gets its id and its address before anything is written: the host moves the focus
 * when an address changes, and that must not happen to someone who is typing (Ekklesia #372).
 */
export const LIST_PATH = "";
export const WRITE_PATH = "items";

export function announcementPath(id: string): string {
  return `items/${id}`;
}

/** The address a new announcement is written at. Nothing is there until something is written. */
export function newAnnouncementPath(id: string): string {
  return `items/new/${id}`;
}

export type Screen =
  | { readonly kind: "list" }
  | { readonly kind: "write" }
  | { readonly kind: "announcement"; readonly id: string; readonly isNew: boolean };

export function screenAt(path: string): Screen {
  if (path === WRITE_PATH) {
    return { kind: "write" };
  }
  const [, isNew, id] = /^items\/(new\/)?([0-9a-f-]{36})$/u.exec(path) ?? [];
  return id === undefined
    ? { kind: "list" }
    : { id, isNew: isNew !== undefined, kind: "announcement" };
}

/** Follows the host as it moves the module: a link, the sidebar, Back or Forward. */
export function useLocationPath(navigation: ModuleUiNavigation): string {
  const subscribe = useCallback(
    (listener: () => void) => navigation.subscribe(listener),
    [navigation],
  );
  return useSyncExternalStore(subscribe, () => navigation.location().path);
}

/** Navigation for a host that has no addresses to give. The module moves between its screens all the
 * same, and nothing it does reaches the address bar. */
export function createLocalNavigation(): ModuleUiNavigation {
  const listeners = new Set<() => void>();
  let location: ModuleUiLocation = { page: undefined, path: LIST_PATH };
  const navigate = (path: string) => {
    location = { page: path === LIST_PATH ? undefined : "items", path };
    for (const listener of [...listeners]) {
      listener();
    }
  };
  return {
    link: (path) => ({
      href: "#",
      onClick: (event: ModuleUiLinkClickEvent) => {
        event.preventDefault();
        navigate(path);
      },
    }),
    location: () => location,
    navigate,
    settings: undefined,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
