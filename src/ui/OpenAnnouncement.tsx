import type { ModuleUiNavigation } from "@ekklesia/module-ui-sdk";
import { Button, ErrorState, LoadingState } from "@ekklesia/ui";
import { type ReactElement, useCallback, useEffect, useRef, useState } from "react";
import type { Announcement, AnnouncementList } from "../shared/announcement.js";
import { parseLink } from "../shared/content.js";
import { Slide } from "../slide/Slide.js";
import type { Abilities, Discarded } from "./AnnouncementsApp.js";
import { type AnnouncementsApi, RequestError } from "./api.js";
import { Draft, wordsOf } from "./draft.js";
import { Editor } from "./Editor.js";
import { Frame, StatusBadge } from "./parts.js";
import { type ChurchDay, whenText } from "./when.js";

export interface OpenAnnouncementProps {
  readonly api: AnnouncementsApi;
  readonly can: Abilities;
  /** The work already in hand on it: a new announcement, or one that is not all stored yet. */
  readonly draft: Draft | undefined;
  readonly id: string;
  /** Opened at the address of a new announcement, which may not exist yet. */
  readonly isNew: boolean;
  readonly list: AnnouncementList | undefined;
  readonly listFailed: boolean;
  readonly navigation: ModuleUiNavigation;
  readonly onClosed: (draft: Draft) => void;
  readonly onDiscarded: (discarded: Discarded) => void;
  readonly onDuplicated: (id: string) => void;
  readonly onOpened: (draft: Draft) => void;
  /** The church's day turned out to be another one than this page thinks. */
  readonly onStale: () => void;
}

/** One announcement at its own address: the editor, or what it says for someone who only reads. */
export function OpenAnnouncement(props: OpenAnnouncementProps): ReactElement {
  const { api, can, id, isNew, list, navigation, onClosed, onOpened, onStale } = props;
  const [draft, setDraft] = useState(props.draft);
  const [read, setRead] = useState<Announcement>();
  const [failure, setFailure] = useState<"missing" | "failed">();

  const load = useCallback(async () => {
    const open = (found: Announcement | null) => setDraft(new Draft(api, id, found));
    setFailure(undefined);
    try {
      const found = await api.find(id);
      if (can.write) {
        open(found);
      } else {
        setRead(found);
      }
    } catch (error) {
      const code = error instanceof RequestError ? error.failure?.code : undefined;
      if (code !== "ANNOUNCEMENTS_NOT_FOUND") {
        setFailure("failed");
      } else if (isNew && can.write) {
        open(null);
      } else {
        setFailure("missing");
      }
    }
  }, [api, can.write, id, isNew]);

  const opened = useRef(false);
  useEffect(() => {
    if (!opened.current) {
      opened.current = true;
      if (draft === undefined) {
        void load();
      } else {
        void draft.refresh();
      }
    }
  }, [draft, load]);

  // Leaving stores what was typed.
  const [opening, closing] = [useRef(onOpened), useRef(onClosed)];
  opening.current = onOpened;
  closing.current = onClosed;
  useEffect(() => {
    if (draft !== undefined) {
      opening.current(draft);
      return () => closing.current(draft);
    }
    return undefined;
  }, [draft, opening, closing]);

  if (failure === "missing") {
    return (
      <Frame navigation={navigation} title="Announcement">
        <ErrorState title="This announcement isn't here any more" />
      </Frame>
    );
  }
  if (failure === "failed" || (list === undefined && props.listFailed)) {
    return (
      <Frame navigation={navigation} title="Announcement">
        <ErrorState
          actions={
            <Button
              onClick={() => {
                onStale();
                if (draft === undefined) {
                  void load();
                }
              }}
            >
              Try again
            </Button>
          }
          title="This announcement could not be loaded"
        />
      </Frame>
    );
  }
  if (list === undefined || (draft === undefined && read === undefined)) {
    return (
      <Frame navigation={navigation} title="Announcement">
        <LoadingState label="Loading" />
      </Frame>
    );
  }
  if (draft !== undefined) {
    return <Editor {...props} church={list} draft={draft} />;
  }
  return (
    <Reading announcement={read as Announcement} api={api} church={list} navigation={navigation} />
  );
}

function Reading(props: {
  readonly announcement: Announcement;
  readonly api: AnnouncementsApi;
  readonly church: ChurchDay;
  readonly navigation: ModuleUiNavigation;
}): ReactElement {
  const words = wordsOf(props.announcement);
  const link = parseLink(words.link);
  return (
    <Frame
      navigation={props.navigation}
      state={
        <span className="announcements-state">
          <StatusBadge status={props.announcement.status} />
          <span>{whenText(props.announcement, props.church)}</span>
        </span>
      }
      title={words.title}
    >
      <div className="announcements-reading">
        <div className="announcements-screen">
          <Slide content={words} picture={props.api.picture(words.pictureId)?.screenUrl} />
        </div>
        {link === undefined ? undefined : (
          <a
            className="announcements-link ek-focusable"
            href={link.href}
            rel="noreferrer"
            target="_blank"
          >
            {link.label}
          </a>
        )}
      </div>
    </Frame>
  );
}
