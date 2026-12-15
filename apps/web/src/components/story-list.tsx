import type { ReactNode } from "react";
import {
  ArchiveIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleMinusIcon,
  FilePenLineIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { ArtifactStatus } from "@concord/contracts";
import { RelativeTime } from "@/components/relative-time";

const states = {
  proposed: [CircleDashedIcon, "text-muted-foreground"],
  approved: [CircleCheckIcon, "text-success"],
  active: [CircleDotIcon, "text-primary"],
  deprecated: [CircleMinusIcon, "text-muted-foreground"],
  superseded: [CircleMinusIcon, "text-muted-foreground"],
  archived: [ArchiveIcon, "text-muted-foreground"],
  draft: [FilePenLineIcon, "text-primary"],
  stale: [TriangleAlertIcon, "text-warning"],
  conflicted: [TriangleAlertIcon, "text-destructive"],
} as const;

type DateLabel = "Created" | "Updated" | "Last saved";

export function StoryList({
  children,
  dateLabel,
  drafts = false,
}: {
  children: ReactNode;
  dateLabel: DateLabel;
  drafts?: boolean;
}) {
  return (
    <div className="@container">
      <div className="grid grid-cols-1 rounded-xl border bg-card text-card-foreground @3xl:grid-cols-[minmax(0,1fr)_7rem_minmax(9rem,20%)_7rem_auto] @3xl:gap-x-4">
        <div
          aria-hidden
          className="col-span-full hidden grid-cols-subgrid items-center rounded-t-xl border-b bg-muted/60 px-4 py-2.5 text-xs font-medium text-muted-foreground @3xl:grid"
        >
          <span>Story</span>
          <span>Status</span>
          <span>{drafts ? "Saved by" : "Owner"}</span>
          <span>{dateLabel}</span>
        </div>
        <ul
          aria-label={drafts ? "Story drafts" : "Published stories"}
          className="col-span-full grid grid-cols-subgrid divide-y"
        >
          {children}
        </ul>
      </div>
    </div>
  );
}

export function StoryRow({
  title,
  status,
  owner,
  date,
  dateLabel,
  checkbox,
  selected,
  actions,
  open,
  children,
}: {
  title: ReactNode;
  status: ArtifactStatus | "draft" | "stale" | "conflicted";
  owner: ReactNode;
  date: string | undefined;
  dateLabel: DateLabel;
  checkbox: ReactNode;
  selected: boolean;
  actions?: ReactNode;
  open?: ReactNode;
  children?: ReactNode;
}) {
  const [Icon, color] = states[status];
  return (
    <li
      data-selected={selected}
      className="relative col-span-full flex min-w-0 scroll-mt-32 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3.5 last:rounded-b-xl hover:bg-muted/50 focus-within:bg-muted/50 data-[selected=true]:bg-primary/5 motion-safe:transition-colors @3xl:grid @3xl:grid-cols-subgrid @3xl:gap-x-4"
    >
      <div className="flex min-w-0 basis-full items-start gap-3 @max-3xl:pe-6">
        {checkbox}
        <div className="flex min-w-0 flex-col gap-1.5">
          <h2 className="text-sm font-semibold leading-5 [overflow-wrap:anywhere]">
            {title}
          </h2>
          {children}
        </div>
      </div>
      <span className="flex items-center gap-1.5 text-xs capitalize @3xl:text-sm">
        <Icon aria-hidden className={`size-4 ${color}`} />
        {status}
      </span>
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground @3xl:text-sm">
        {owner}
      </div>
      <div className="text-xs text-muted-foreground @max-3xl:ms-auto @3xl:text-sm">
        {date && (
          <>
            <span className="sr-only">{dateLabel} </span>
            <RelativeTime iso={date} />
          </>
        )}
      </div>
      <div className="contents @3xl:flex @3xl:items-center @3xl:justify-end @3xl:gap-2">
        {actions && (
          <div className="flex justify-end @max-3xl:basis-full">{actions}</div>
        )}
        {open && (
          <span className="inline-flex @max-3xl:absolute @max-3xl:end-2 @max-3xl:top-2.5">
            {open}
          </span>
        )}
      </div>
    </li>
  );
}
