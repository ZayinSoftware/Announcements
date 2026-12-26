import { Button, Field, InlineNotice, Panel, TextInput } from "@ekklesia/ui";
import { type ReactElement, type ReactNode, useRef, useState, useSyncExternalStore } from "react";
import type { Announcement, Picture } from "../shared/announcement.js";
import {
  type AnnouncementContent,
  CONTENT_LIMITS,
  cleanText,
  fitLines,
  isCalendarDate,
  type PublishProblem,
  publishProblems,
  sameContent,
} from "../shared/content.js";
import { Slide } from "../slide/Slide.js";
import { type AnnouncementsApi, newerAnnouncement, newId, RequestError } from "./api.js";
import { type Draft, type DraftState, type Upload, wordsOf } from "./draft.js";
import { Menu, type MenuItem } from "./Menu.js";
import type { OpenAnnouncementProps } from "./OpenAnnouncement.js";
import { PictureField } from "./PictureField.js";
import { Frame, StatusBadge, WorkBadges } from "./parts.js";
import type { ChurchDay } from "./when.js";

const PROBLEM_TEXT: Readonly<Record<PublishProblem, string>> = {
  "link-invalid": "This isn't a web address",
  "title-missing": "Add a title",
  "until-already-past": "This day has passed",
  "until-before-from": "This is before it starts",
};

type Trouble = "changed" | "failed";

export function Editor(
  props: Omit<OpenAnnouncementProps, "draft"> & {
    readonly church: ChurchDay;
    readonly draft: Draft;
  },
): ReactElement {
  const { api, can, church, draft, id, navigation } = props;
  const state = useSyncExternalStore(draft.subscribe, draft.state);
  const { content, latest, newer } = state;
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<Trouble>();
  /** Someone asked to publish it, so everything that is missing is worth saying now. */
  const [asked, setAsked] = useState(false);
  const [undo, setUndo] = useState<AnnouncementContent>();
  const form = useRef<HTMLDivElement>(null);

  const status = latest?.status ?? "draft";
  const published = latest?.published ?? null;
  const unpublished = published === null || !sameContent(content, published);
  const ready = latest?.work?.ready === true;
  const problems = publishProblems(content, church.today);

  const touch = () => {
    setTrouble(undefined);
    setUndo(undefined);
  };

  const edit = (change: Partial<AnnouncementContent>) => {
    touch();
    if ("pictureId" in change) {
      draft.stopUpload();
    }
    draft.edit(change);
  };

  /** Does something with the announcement as it stands, once everything put in is stored. */
  const act = async (action: (now: Announcement) => Promise<Announcement | undefined>) => {
    setBusy(true);
    setTrouble(undefined);
    setUndo(undefined);
    try {
      const uploading = draft.state().upload === "running";
      const stored = await draft.finish();
      // Nobody means to publish it without the picture they just chose.
      const missing = uploading && draft.state().upload !== "none";
      const now = stored && !missing ? draft.state().latest : null;
      const answer = now === null ? undefined : await action(now);
      if (answer !== undefined) {
        draft.adopt(answer);
        setAsked(false);
      }
    } catch (error) {
      const found = newerAnnouncement(error);
      if (found !== undefined) {
        const wanted = draft.state().content;
        draft.adopt(found);
        // Not news when it is what this person was after: their first answer got lost on the way.
        if (found.work?.draft !== null || !sameContent(wanted, wordsOf(found))) {
          setTrouble("changed");
        }
      } else {
        setTrouble("failed");
        if (error instanceof RequestError && error.failure?.code === "ANNOUNCEMENTS_NOT_READY") {
          // The server sees something this page does not: most likely midnight has passed.
          setAsked(true);
          setTrouble(undefined);
          props.onStale();
        }
      }
    } finally {
      setBusy(false);
    }
  };

  /** Publishes, or marks it ready, unless something is missing. Then it says what, and goes there. */
  const submit = (action: (now: Announcement) => Promise<Announcement>) => {
    const [problem] = publishProblems(draft.state().content, church.today);
    if (problem !== undefined) {
      setAsked(true);
      const field = problem === "title-missing" ? "title" : problem.split("-")[0];
      form.current?.querySelector<HTMLElement>(`[name="${field}"]`)?.focus();
      return;
    }
    void act(action);
  };

  const discard = () => {
    draft.stopUpload();
    return act(async (now) => {
      const thrownAway = draft.state().content;
      const answer = await api.discard(id, now.work?.version ?? 0);
      if (answer === null) {
        props.onDiscarded({ content: thrownAway, id });
        return undefined;
      }
      draft.adopt(answer);
      setUndo(thrownAway);
      return undefined;
    });
  };

  let primary: ReactNode;
  if (unpublished && can.publish) {
    primary = (
      <Button
        disabled={busy || newer !== null}
        onClick={() => submit((now) => api.publish(id, now.work?.version ?? 0))}
        variant="primary"
      >
        {status === "current" || status === "scheduled" ? "Publish changes" : "Publish"}
      </Button>
    );
  } else if (unpublished && ready) {
    primary = (
      <Button disabled={busy} onClick={() => void act(() => api.markReady(id, false))}>
        Not ready yet
      </Button>
    );
  } else if (unpublished) {
    primary = (
      <Button
        disabled={busy || newer !== null}
        onClick={() => submit(() => api.markReady(id, true))}
        variant="primary"
      >
        Ready to publish
      </Button>
    );
  } else if (can.publish && latest?.takenDownAt != null && problems.length === 0) {
    primary = (
      <Button disabled={busy} onClick={() => void act(() => api.putBack(id))} variant="primary">
        Put back
      </Button>
    );
  }

  const more: MenuItem[] = [];
  if (latest !== null) {
    more.push({
      label: "Duplicate",
      onSelect: () => {
        const copy = newId();
        void act(async () => {
          await api.duplicate(id, copy);
          props.onDuplicated(copy);
          return undefined;
        });
      },
    });
    if (can.publish && (status === "current" || status === "scheduled")) {
      more.push({ label: "Take down", onSelect: () => void act(() => api.takeDown(id)) });
    }
    if (unpublished) {
      more.push({
        label: published === null ? "Discard draft" : "Discard changes",
        onSelect: () => void discard(),
      });
    }
  }

  return (
    <Frame
      actions={
        <>
          <span className="announcements-wide">{primary}</span>
          {more.length === 0 ? undefined : (
            <Menu disabled={busy || newer !== null} items={more} label="More" />
          )}
        </>
      }
      navigation={navigation}
      state={
        <span className="announcements-state">
          <StatusBadge status={status} />
          {latest === null ? undefined : <WorkBadges announcement={latest} />}
          <SavingText onRetry={() => void draft.flush()} state={state} />
        </span>
      }
      title={
        content.title.trim() || (latest === null ? "New announcement" : "Untitled announcement")
      }
    >
      {newer === null ? undefined : <Conflict api={api} draft={draft} newer={newer} />}
      {trouble === undefined ? undefined : (
        <InlineNotice tone={trouble === "changed" ? "warning" : "danger"}>
          {trouble === "changed"
            ? "Someone else changed this. Here is how it is now."
            : "That didn't work. Try again."}
        </InlineNotice>
      )}
      {undo === undefined ? undefined : (
        <InlineNotice>
          <div className="announcements-notice">
            <span>Changes discarded</span>
            <Button
              onClick={() => {
                draft.edit(undo);
                setUndo(undefined);
              }}
              size="sm"
            >
              Undo
            </Button>
          </div>
        </InlineNotice>
      )}
      <div className="announcements-editor">
        <Panel>
          <div ref={form}>
            <Fields
              asked={asked}
              content={content}
              onEdit={edit}
              onUpload={(file) => {
                touch();
                draft.upload(file);
              }}
              picture={api.picture(content.pictureId)}
              // A past announcement's own last day is over, which is no mistake.
              problems={
                unpublished
                  ? problems
                  : problems.filter((problem) => problem !== "until-already-past")
              }
              upload={state.upload}
            />
          </div>
        </Panel>
        <div className="announcements-preview">
          <span className="ek-field__label">On screens</span>
          <div aria-hidden="true" className="announcements-screen">
            <Slide
              content={content}
              picture={api.picture(content.pictureId)?.screenUrl}
              placeholder="Title"
            />
          </div>
        </div>
      </div>
      {primary === undefined ? undefined : (
        <div className="announcements-bottom">
          <div className="announcements-bottom__bar">{primary}</div>
        </div>
      )}
    </Frame>
  );
}

/** Whether what was typed is stored, next to where it was typed. */
function SavingText(props: {
  readonly state: DraftState;
  readonly onRetry: () => void;
}): ReactElement {
  const { content, latest, newer, upload } = props.state;
  const uploading = upload === "running";
  const saving = uploading && props.state.saving === "saved" ? "saving" : props.state.saving;
  const untouched = latest === null && !uploading && sameContent(content, wordsOf(null));
  return (
    <span className="announcements-saving" role="status">
      {untouched || newer !== null ? undefined : saving === "saved" ? (
        "Saved"
      ) : saving === "saving" ? (
        "Saving"
      ) : (
        <>
          <span className="announcements-saving__failed">Not saved</span>
          <Button onClick={props.onRetry} size="sm">
            Try again
          </Button>
        </>
      )}
    </span>
  );
}

/** Two people wrote at the same time. Nothing is stored until this one says which words to keep. */
function Conflict(props: {
  readonly api: AnnouncementsApi;
  readonly draft: Draft;
  readonly newer: Announcement;
}): ReactElement {
  const { api, draft, newer } = props;
  const theirs = wordsOf(newer);
  return (
    <InlineNotice title="Someone else changed this while you were writing" tone="warning">
      <div className="announcements-conflict">
        <div className="announcements-screen">
          <Slide content={theirs} picture={api.picture(theirs.pictureId)?.screenUrl} />
        </div>
        <div className="announcements-conflict__choice">
          <span>This is their version.</span>
          <Button onClick={() => draft.resolve("theirs")}>Use theirs</Button>
          <Button onClick={() => draft.resolve("mine")}>Keep mine</Button>
        </div>
      </div>
    </InlineNotice>
  );
}

/** How near its limit a text has to be before the room left is worth showing. */
const NEARLY_FULL = 20;

function roomLeft(text: string, limit: number): string | undefined {
  const left = limit - text.length;
  return left > NEARLY_FULL ? undefined : `${left} left`;
}

function Fields(props: {
  readonly asked: boolean;
  readonly content: AnnouncementContent;
  readonly onEdit: (change: Partial<AnnouncementContent>) => void;
  readonly onUpload: (file: File) => void;
  readonly picture: Picture | undefined;
  readonly problems: readonly PublishProblem[];
  readonly upload: Upload;
}): ReactElement {
  const { asked, content, onEdit, problems } = props;
  const [leftLink, setLeftLink] = useState(false);
  const show = (problem: PublishProblem, when = true) =>
    when && problems.includes(problem) ? { error: PROBLEM_TEXT[problem] } : {};
  const hint = (text: string | undefined) => (text === undefined ? {} : { hint: text });

  return (
    <div className="announcements-fields">
      <Field
        label="Title"
        {...show("title-missing", asked)}
        {...hint(roomLeft(content.title, CONTENT_LIMITS.title))}
      >
        {(control) => (
          <TextInput
            {...control}
            autoComplete="off"
            maxLength={CONTENT_LIMITS.title}
            name="title"
            onChange={(event) => onEdit({ title: cleanText(event.target.value) })}
            value={content.title}
          />
        )}
      </Field>
      <Field label="Message" {...hint(roomLeft(content.message, CONTENT_LIMITS.message))}>
        {(control) => (
          <textarea
            {...control}
            className="ek-control ek-focusable announcements-message"
            maxLength={CONTENT_LIMITS.message}
            name="message"
            onChange={(event) => onEdit({ message: fitLines(cleanText(event.target.value)) })}
            rows={4}
            value={content.message}
          />
        )}
      </Field>
      <PictureField
        content={content}
        onEdit={onEdit}
        onUpload={props.onUpload}
        picture={props.picture}
        upload={props.upload}
      />
      <Field label="Link" {...show("link-invalid", asked || leftLink)}>
        {(control) => (
          <TextInput
            {...control}
            autoCapitalize="none"
            autoComplete="off"
            inputMode="url"
            maxLength={CONTENT_LIMITS.link}
            name="link"
            onBlur={() => setLeftLink(true)}
            onChange={(event) => onEdit({ link: cleanText(event.target.value) })}
            onFocus={() => setLeftLink(false)}
            spellCheck={false}
            value={content.link}
          />
        )}
      </Field>
      <div className="announcements-dates">
        <Field label="Show from">
          {(control) => (
            <DateInput
              control={control}
              name="from"
              onChange={(showFrom) => onEdit({ showFrom })}
              value={content.showFrom}
            />
          )}
        </Field>
        <Field label="Until" {...show("until-before-from")} {...show("until-already-past")}>
          {(control) => (
            <DateInput
              control={control}
              name="until"
              onChange={(showUntil) => onEdit({ showUntil })}
              value={content.showUntil}
            />
          )}
        </Field>
      </div>
    </div>
  );
}

/**
 * A day, or none. While a year is being typed the browser reports days in the year 2 and 20, which the
 * box keeps showing and nobody else hears about.
 */
function DateInput(props: {
  readonly control: object;
  readonly name: string;
  readonly value: string | null;
  readonly onChange: (day: string | null) => void;
}): ReactElement {
  const [typed, setTyped] = useState<string>();
  return (
    <TextInput
      {...props.control}
      name={props.name}
      onBlur={() => setTyped(undefined)}
      onChange={(event) => {
        const { value } = event.target;
        const whole = value === "" || isCalendarDate(value);
        setTyped(whole ? undefined : value);
        if (whole) {
          props.onChange(value === "" ? null : value);
        }
      }}
      type="date"
      value={typed ?? props.value ?? ""}
    />
  );
}
