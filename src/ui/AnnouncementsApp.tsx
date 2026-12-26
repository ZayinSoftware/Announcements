import type { ModuleUiHostContext } from "@ekklesia/module-ui-sdk";
import { EmptyState } from "@ekklesia/ui";
import {
  type ReactElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { AnnouncementList } from "../shared/announcement.js";
import type { AnnouncementContent } from "../shared/content.js";
import { createApi, newId } from "./api.js";
import { Draft } from "./draft.js";
import { Drafts } from "./drafts.js";
import { ListScreen } from "./ListScreen.js";
import {
  announcementPath,
  createLocalNavigation,
  LIST_PATH,
  newAnnouncementPath,
  screenAt,
  useLocationPath,
} from "./location.js";
import { OpenAnnouncement } from "./OpenAnnouncement.js";

/** What the person may do, as far as the page shows. The server decides what really happens. */
export interface Abilities {
  readonly write: boolean;
  readonly publish: boolean;
}

/** A draft someone just threw away, while they can still change their mind. */
export interface Discarded {
  readonly id: string;
  readonly content: AnnouncementContent;
}

export interface Overview {
  /** The last list that loaded. It stays on screen while a newer one is fetched. */
  readonly list: AnnouncementList | undefined;
  readonly failed: boolean;
}

export function AnnouncementsApp(props: { readonly context: ModuleUiHostContext }): ReactElement {
  const { context } = props;
  if (!context.permissions.has("announcements.read")) {
    return (
      <div className="ek-root">
        <EmptyState title="You can't see announcements" />
      </div>
    );
  }
  return <Screens context={context} />;
}

function Screens({ context }: { readonly context: ModuleUiHostContext }): ReactElement {
  const api = useMemo(() => createApi(context.api), [context.api]);
  const navigation = useMemo(
    () => context.navigation ?? createLocalNavigation(),
    [context.navigation],
  );
  const can: Abilities = {
    publish: context.permissions.has("announcements.publish"),
    write: context.permissions.has("announcements.write"),
  };
  const path = useLocationPath(navigation);
  const screen = screenAt(path);
  const root = useRef<HTMLDivElement>(null);

  // Work in progress outlives the editor it was typed in, until it is stored.
  const stored = useRef(() => {});
  const [drafts] = useState(() => new Drafts(() => stored.current()));
  const unsaved = useSyncExternalStore(drafts.subscribe, drafts.unsaved);
  const [overview, setOverview] = useState<Overview>({ failed: false, list: undefined });
  const [discarded, setDiscarded] = useState<Discarded>();

  const reload = useCallback(async () => {
    // The list has to show what was typed a moment ago.
    await drafts.flush();
    try {
      const list = await api.list();
      setOverview({ failed: false, list });
    } catch {
      setOverview((current) => ({ ...current, failed: true }));
    }
  }, [api, drafts]);
  stored.current = () => void reload();

  const atList = screen.kind === "list";
  useEffect(() => {
    void reload();
    return atList ? () => setDiscarded(undefined) : undefined;
  }, [atList, reload]);

  // Someone switching away may not come back, and someone coming back may find news.
  useEffect(() => {
    const owner = root.current?.ownerDocument;
    const onChange = () => {
      if (owner?.visibilityState === "hidden") {
        void drafts.flush();
      } else {
        void reload();
        drafts.refresh();
      }
    };
    owner?.addEventListener("visibilitychange", onChange);
    return () => owner?.removeEventListener("visibilitychange", onChange);
  }, [drafts, reload]);

  const write = (options?: { readonly replace: boolean }) => {
    const id = newId();
    drafts.add(new Draft(api, id, null));
    navigation.navigate(newAnnouncementPath(id), options);
  };

  // The sidebar's "Write" starts a new announcement, for whoever may. Any other address with nothing
  // behind it is the list's.
  const starts = screen.kind === "write" && can.write;
  const lost = !starts && screen.kind !== "announcement" && path !== LIST_PATH;
  useLayoutEffect(() => {
    if (starts) {
      write({ replace: true });
    } else if (lost) {
      navigation.navigate(LIST_PATH, { replace: true });
    }
  });

  return (
    <div className="ek-root announcements-page" ref={root}>
      {starts ? undefined : screen.kind !== "announcement" ? (
        <ListScreen
          api={api}
          can={can}
          discarded={discarded}
          navigation={navigation}
          onRetry={() => void reload()}
          onWrite={() => write()}
          onUndo={async ({ content, id }) => {
            await api.create(id, content);
            setDiscarded(undefined);
            await reload();
          }}
          overview={overview}
          unsaved={unsaved}
        />
      ) : (
        <OpenAnnouncement
          api={api}
          can={can}
          draft={drafts.find(screen.id)}
          id={screen.id}
          isNew={screen.isNew}
          key={screen.id}
          list={overview.list}
          listFailed={overview.failed}
          navigation={navigation}
          onClosed={(draft) => void drafts.closed(draft)}
          onDiscarded={(gone) => {
            navigation.navigate(LIST_PATH);
            setDiscarded(gone);
          }}
          onDuplicated={(id) => navigation.navigate(announcementPath(id))}
          onOpened={(draft) => drafts.opened(draft)}
          onStale={() => void reload()}
        />
      )}
    </div>
  );
}
