import type { ModuleUiNavigation } from "@ekklesia/module-ui-sdk";
import { Badge, type EkklesiaStatusTone, PageHeader } from "@ekklesia/ui";
import type { ReactElement, ReactNode } from "react";
import type { Announcement, AnnouncementStatus } from "../shared/announcement.js";
import { LIST_PATH } from "./location.js";

const STATUS: Readonly<
  Record<AnnouncementStatus, { readonly label: string; readonly tone: EkklesiaStatusTone }>
> = {
  current: { label: "Current", tone: "success" },
  draft: { label: "Draft", tone: "neutral" },
  past: { label: "Past", tone: "neutral" },
  scheduled: { label: "Scheduled", tone: "info" },
};

export function StatusBadge(props: { readonly status: AnnouncementStatus }): ReactElement {
  const { label, tone } = STATUS[props.status];
  return <Badge tone={tone}>{label}</Badge>;
}

/** What is waiting on an announcement: a mark for whoever may publish, or changes nobody published. */
export function WorkBadges(props: {
  readonly announcement: Announcement;
}): ReactElement | undefined {
  const { published, work } = props.announcement;
  if (work?.draft === null || work === null) {
    return undefined;
  }
  if (work.ready) {
    return <Badge tone="info">Ready to publish</Badge>;
  }
  return published === null ? undefined : <Badge tone="warning">Changes not published</Badge>;
}

/** The page around one announcement: the way back, its title, and what can be done with it. */
export function Frame(props: {
  readonly navigation: ModuleUiNavigation;
  readonly title: string;
  readonly state?: ReactNode;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}): ReactElement {
  const { navigation } = props;
  return (
    <>
      <PageHeader
        actions={props.actions}
        back={{
          href: navigation.link(LIST_PATH).href,
          label: "Announcements",
          onBack: () => navigation.navigate(LIST_PATH),
        }}
        className="announcements-header"
        description={props.state}
        title={props.title}
      />
      {props.children}
    </>
  );
}
