import type { ModuleUiNavigation } from "@ekklesia/module-ui-sdk";
import {
  Button,
  EmptyState,
  ErrorState,
  InlineNotice,
  PageHeader,
  Skeleton,
  SkeletonGroup,
} from "@ekklesia/ui";
import { ChevronRight, Plus } from "lucide-react";
import { type ReactElement, type ReactNode, useId, useState } from "react";
import type { Announcement, AnnouncementStatus } from "../shared/announcement.js";
import { Slide } from "../slide/Slide.js";
import type { Abilities, Discarded, Overview } from "./AnnouncementsApp.js";
import type { AnnouncementsApi } from "./api.js";
import { type Draft, wordsOf } from "./draft.js";
import { announcementPath } from "./location.js";
import { WorkBadges } from "./parts.js";
import { type ChurchDay, whenText } from "./when.js";

export function ListScreen(props: {
  readonly api: AnnouncementsApi;
  readonly can: Abilities;
  readonly discarded: Discarded | undefined;
  readonly navigation: ModuleUiNavigation;
  readonly onRetry: () => void;
  readonly onUndo: (discarded: Discarded) => Promise<void>;
  readonly onWrite: () => void;
  readonly overview: Overview;
  readonly unsaved: readonly Draft[];
}): ReactElement {
  const { can, discarded, navigation, overview } = props;
  const { list } = overview;
  const having = (status: AnnouncementStatus) =>
    list?.announcements.filter((announcement) => announcement.status === status) ?? [];
  const [current, scheduled, drafts] = [having("current"), having("scheduled"), having("draft")];
  const nothing = list?.announcements.length === 0 && list.pastCount === 0;
  const cards = (announcements: readonly Announcement[], church: ChurchDay) =>
    announcements.map((announcement) => (
      <Card
        announcement={announcement}
        api={props.api}
        church={church}
        key={announcement.id}
        navigation={navigation}
      />
    ));

  return (
    <>
      <PageHeader
        actions={
          can.write ? (
            <Button onClick={props.onWrite} variant="primary">
              <Plus aria-hidden size={18} />
              New
            </Button>
          ) : undefined
        }
        className="announcements-header"
        title="Announcements"
      />
      {discarded === undefined ? undefined : (
        <DiscardedNotice discarded={discarded} onUndo={props.onUndo} />
      )}
      {props.unsaved.map((draft) => (
        <InlineNotice key={draft.id} tone="warning">
          <div className="announcements-notice">
            <span>
              "{draft.state().content.title.trim() || "Untitled announcement"}" isn't saved yet
            </span>
            <Button onClick={() => navigation.navigate(announcementPath(draft.id))} size="sm">
              Open
            </Button>
          </div>
        </InlineNotice>
      ))}
      {list === undefined && overview.failed ? (
        <ErrorState
          actions={<Button onClick={props.onRetry}>Try again</Button>}
          title="Announcements could not be loaded"
        />
      ) : undefined}
      {list === undefined && !overview.failed ? <LoadingCards /> : undefined}
      {list === undefined || list.timeZoneKnown ? undefined : (
        <InlineNotice tone="warning">
          <span>
            The time zone in Settings isn't one that exists, so dates follow {list.timeZone}.{" "}
            {navigation.settings === undefined ? undefined : (
              <a className="announcements-link" {...navigation.settings.link()}>
                Settings
              </a>
            )}
          </span>
        </InlineNotice>
      )}
      {list === undefined || list.screens === "used" || current.length === 0 ? undefined : (
        <InlineNotice tone="info">
          <span>
            No screen shows announcements yet.{" "}
            {list.screens === "unused"
              ? "Add them to a timeline in Signage."
              : "Screens need the Signage module."}
          </span>
        </InlineNotice>
      )}
      {nothing ? (
        <EmptyState
          action={
            can.write ? (
              <Button onClick={props.onWrite} variant="primary">
                Write one
              </Button>
            ) : undefined
          }
          title="No announcements yet"
        />
      ) : undefined}
      {list === undefined ? undefined : (
        <>
          <Section count={current.length} title="Current">
            {cards(current, list)}
          </Section>
          <div
            className="announcements-pair"
            data-beside={scheduled.length <= 2 && drafts.length <= 2 ? "" : undefined}
          >
            <Section count={scheduled.length} title="Scheduled">
              {cards(scheduled, list)}
            </Section>
            <Section count={drafts.length} title="Drafts">
              {cards(drafts, list)}
            </Section>
          </div>
          {list.pastCount === 0 ? undefined : (
            <Past api={props.api} cards={cards} church={list} count={list.pastCount} />
          )}
        </>
      )}
    </>
  );
}

function Section(props: {
  readonly title: string;
  readonly count: number;
  readonly children: ReactNode;
}): ReactElement | undefined {
  const heading = useId();
  if (props.count === 0) {
    return undefined;
  }
  return (
    <section aria-labelledby={heading} className="announcements-section">
      <h2 className="announcements-section__title" id={heading}>
        {props.title} <span>{props.count}</span>
      </h2>
      <div className="announcements-cards">{props.children}</div>
    </section>
  );
}

/** One announcement, drawn as people see it: what is published, or the draft while nothing is. */
function Card(props: {
  readonly announcement: Announcement;
  readonly api: AnnouncementsApi;
  readonly church: ChurchDay;
  readonly navigation: ModuleUiNavigation;
}): ReactElement {
  const { announcement, church, navigation } = props;
  const shown = announcement.published ?? wordsOf(announcement);
  const link = navigation.link(announcementPath(announcement.id));
  return (
    <a className="announcements-card ek-focusable" href={link.href} onClick={link.onClick}>
      <div aria-hidden="true">
        <Slide content={shown} picture={props.api.picture(shown.pictureId)?.thumbnailUrl} />
      </div>
      <div className="announcements-card__copy">
        <span className="announcements-card__title">
          {shown.title.trim() || "Untitled announcement"}
        </span>
        <span className="announcements-card__when">{whenText(announcement, church)}</span>
        <WorkBadges announcement={announcement} />
      </div>
    </a>
  );
}

function Past(props: {
  readonly api: AnnouncementsApi;
  readonly cards: (announcements: readonly Announcement[], church: ChurchDay) => ReactNode;
  readonly church: ChurchDay;
  readonly count: number;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<readonly Announcement[]>([]);
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  const panel = useId();

  const more = async (from: readonly Announcement[]) => {
    setState("loading");
    try {
      const page = await props.api.past(from.length);
      const known = new Set(from.map((announcement) => announcement.id));
      setFound([...from, ...page.announcements.filter(({ id }) => !known.has(id))]);
      setState("idle");
    } catch {
      setState("failed");
    }
  };

  return (
    <section className="announcements-section">
      <h2 className="announcements-section__title">
        <button
          aria-controls={panel}
          aria-expanded={open}
          className="announcements-disclosure ek-focusable"
          onClick={() => {
            setOpen(!open);
            if (!open) {
              void more([]);
            }
          }}
          type="button"
        >
          <ChevronRight aria-hidden size={18} />
          Past <span>{props.count}</span>
        </button>
      </h2>
      <div className="announcements-section__more" hidden={!open} id={panel}>
        {open ? (
          <div className="announcements-cards">{props.cards(found, props.church)}</div>
        ) : null}
        {state === "loading" && found.length === 0 ? <LoadingCards /> : undefined}
        {state === "failed" ? (
          <ErrorState
            actions={<Button onClick={() => void more(found)}>Try again</Button>}
            title="Past announcements could not be loaded"
          />
        ) : undefined}
        {state !== "failed" && found.length > 0 && found.length < props.count ? (
          <Button disabled={state === "loading"} onClick={() => void more(found)}>
            Show more
          </Button>
        ) : undefined}
      </div>
    </section>
  );
}

function DiscardedNotice(props: {
  readonly discarded: Discarded;
  readonly onUndo: (discarded: Discarded) => Promise<void>;
}): ReactElement {
  const [failed, setFailed] = useState(false);
  return (
    <InlineNotice tone={failed ? "danger" : "info"}>
      <div className="announcements-notice">
        <span>{failed ? "It could not be brought back." : "Draft discarded"}</span>
        <Button
          onClick={() => {
            setFailed(false);
            props.onUndo(props.discarded).catch(() => setFailed(true));
          }}
          size="sm"
        >
          {failed ? "Try again" : "Undo"}
        </Button>
      </div>
    </InlineNotice>
  );
}

function LoadingCards(): ReactElement {
  return (
    <SkeletonGroup className="announcements-cards" label="Loading announcements">
      {["one", "two", "three", "four"].map((card) => (
        <Skeleton height="12rem" key={card} shape="block" />
      ))}
    </SkeletonGroup>
  );
}
