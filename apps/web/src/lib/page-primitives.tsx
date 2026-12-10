import * as concord from "@/api/generated/concord";
import { useEffect } from "react";
import type {
  ArtifactCollection,
  RepositoryConnection,
  Workspace,
} from "@concord/contracts";
import { RefreshCwIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api-client";

export const displayTitle =
  "text-3xl sm:text-4xl font-semibold tracking-tight leading-[1.1] text-balance";
export const pageTitle =
  "text-[1.625rem] sm:text-[2rem] font-semibold tracking-[-0.025em] leading-[1.15]";
export const pagePad = "min-w-0 px-5 py-6 sm:px-8 sm:py-7 pb-20";
export const studioContainer = "mx-auto w-full max-w-[1320px]";
export const surfaceCard = "border-border/80 ring-border/80 bg-card/70";
export const inspectorCard = "border-border/80 ring-border/80 bg-card/55";
export const cardHeaderBorder = "border-b border-border/70 pb-4";
export const cardSectionTitle = "text-[0.95rem] font-semibold tracking-tight";
export const sectionTitle = "text-base font-semibold tracking-tight";
export const eyebrow = "text-xs font-medium text-muted-foreground";
export const pin =
  "break-all rounded border-l-2 border-pin bg-pin-surface px-1.5 py-0.5 font-mono text-xs text-pin box-decoration-clone";
export const ledgerHead =
  "flex items-baseline justify-between gap-4 border-b pb-3";
export const ledgerCount =
  "text-xs font-medium text-muted-foreground tabular-nums";
export const traceabilityRow =
  "flex min-w-0 flex-col gap-1 border-b border-border/70 pb-3.5 last:border-b-0 last:pb-0";
export const markdownBody =
  "markdown-body max-w-[68ch] text-[0.96875rem] leading-[1.72] text-foreground/92 [&>:first-child]:mt-0 [&_:is(h1,h2,h3)]:font-heading [&_:is(h1,h2,h3)]:tracking-[-0.015em] [&_:is(h1,h2,h3)]:text-foreground [&_h1]:mt-8 [&_h1]:mb-3 [&_h1]:text-[1.375rem] [&_h1]:font-semibold [&_h1]:leading-[1.25] [&_h2]:mt-8 [&_h2]:mb-3 [&_h2]:text-[1.125rem] [&_h2]:font-semibold [&_h2]:leading-[1.3] [&_h3]:mt-6 [&_h3]:mb-2 [&_h3]:text-[0.975rem] [&_h3]:font-semibold [&_h3]:leading-[1.35] [&_h4]:mt-5 [&_h4]:mb-1.5 [&_h4]:text-sm [&_h4]:font-semibold [&_p]:my-3.5 [&_ul]:my-3.5 [&_ul]:list-disc [&_ul]:space-y-1.5 [&_ul]:pl-5 [&_ul]:marker:text-muted-foreground [&_ol]:my-3.5 [&_ol]:list-decimal [&_ol]:space-y-1.5 [&_ol]:pl-5 [&_ol]:marker:text-muted-foreground [&_li]:leading-[1.65] [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-4 [&_pre]:my-4 [&_pre]:max-w-full [&_pre]:overflow-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-border/70 [&_pre]:bg-muted/60 [&_pre]:p-4 [&_code]:font-mono [&_code]:text-[0.84em] [&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-muted/80 [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_blockquote]:my-4 [&_blockquote]:border-l-2 [&_blockquote]:border-primary/60 [&_blockquote]:pl-4 [&_blockquote]:text-muted-foreground [&_hr]:my-6 [&_hr]:border-border/70";

export const repositoryStatusCopy = {
  current: "Current",
  stale: "Stale",
  unavailable: "Unavailable",
  never_synchronized: "Never synchronized",
} as const;

export const statusVariant = (
  status: RepositoryConnection["status"] | "empty",
) =>
  status === "unavailable"
    ? "destructive"
    : status === "current"
      ? "default"
      : "outline";

export const sessionOptions = { query: { retry: false } } as const;

export function useWorkspace(workspaceId: string) {
  return concord.useGetApiWorkspaces({
    query: {
      select: (workspaces) =>
        workspaces.find((workspace) => workspace.id === workspaceId),
    },
  });
}

export function ErrorAlert({
  message,
  title = "Something went wrong",
  onRetry,
}: {
  message: string;
  title?: string;
  onRetry?: () => void;
}) {
  return (
    <Alert variant="destructive">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2">
        <p>{message}</p>
        {onRetry ? (
          <Button type="button" size="sm" variant="outline" onClick={onRetry}>
            <RefreshCwIcon data-icon="inline-start" />
            Retry
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

export function ListSkeleton({
  label,
  rows = 3,
  rowClassName = "h-16",
}: {
  label: string;
  rows?: number;
  rowClassName?: string;
}) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-3">
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className={`${rowClassName} w-full`} />
      ))}
    </div>
  );
}

export function RequestErrorAlert({
  error,
  title = "Something went wrong",
}: {
  error: Error;
  title?: string;
}) {
  const code = error instanceof ApiError ? error.code : undefined;
  return (
    <Alert variant="destructive">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>{error.message}</p>
        {code ? (
          <code className="mt-2 block font-mono text-xs">{code}</code>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

export function Wordmark({ large = false }: { large?: boolean }) {
  return (
    <span
      className={`inline-flex items-center font-heading leading-none font-semibold tracking-[-.02em] text-foreground ${large ? "gap-3 text-[1.875rem]" : "gap-2.5 text-[1.5rem]"}`}
    >
      <svg
        aria-hidden
        viewBox="0 0 24 24"
        className={`shrink-0 text-primary ${large ? "size-8" : "size-6"}`}
      >
        <path d="M1 12h22" stroke="currentColor" strokeWidth="2" />
        <circle
          cx="12"
          cy="12"
          r="7"
          fill="var(--background)"
          stroke="currentColor"
          strokeWidth="2.25"
        />
        <circle cx="12" cy="12" r="3" fill="var(--pin)" />
      </svg>
      Concord
    </span>
  );
}

export function Revision({
  time,
  title,
  description,
  code,
  muted = false,
}: {
  time: React.ReactNode;
  title: string;
  description: string;
  code?: string;
  muted?: boolean;
}) {
  return (
    <article
      className={`grid grid-cols-1 gap-x-6 gap-y-2 border-b py-4 sm:grid-cols-[120px_minmax(0,1fr)] ${muted ? "text-muted-foreground" : ""}`}
    >
      <span className="font-mono text-xs text-muted-foreground">{time}</span>
      <div className="min-w-0">
        <h3 className="text-sm font-medium">{title}</h3>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          {description}
        </p>
        {code ? (
          <code className="mt-2 block wrap-anywhere font-mono text-xs">
            {code}
          </code>
        ) : null}
      </div>
    </article>
  );
}

export function useDocumentTitle(
  page: string | undefined,
  workspaceName?: string,
) {
  useEffect(() => {
    const parts = [page, workspaceName, "Concord"].filter(Boolean);
    document.title = parts.join(" · ");
  }, [page, workspaceName]);
}

export function PageHeading({
  children,
  description,
}: {
  children: React.ReactNode;
  description?: React.ReactNode;
}) {
  return (
    <div className="pb-5">
      <h1 className={pageTitle}>{children}</h1>
      {description ? (
        <p className="mt-1.5 max-w-[68ch] text-sm text-muted-foreground">
          {description}
        </p>
      ) : null}
    </div>
  );
}

export function PageSkeleton() {
  return (
    <div className={`${pagePad} flex max-w-6xl flex-col gap-5`}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-28 rounded-xl" />
      </div>
      <Skeleton className="h-64 rounded-xl" />
    </div>
  );
}

export function WorkspaceShell({
  workspace,
  active,
  title,
  children,
}: {
  workspace: Workspace | undefined;
  active: string;
  title?: string | undefined;
  children: React.ReactNode;
}) {
  const defaultTitles: Record<string, string> = {
    activity: "Overview",
    product: "Stories",
    design: "Design",
    code: "Code",
    workbench: "Workbench",
    delivery: "Delivery",
    repositories: "Sources",
    agents: "Agents & skills",
    members: "Members",
    settings: "Settings",
    artifacts: "Documents",
  };
  useDocumentTitle(title ?? defaultTitles[active], workspace?.name);
  return <>{children}</>;
}

export function SourceNotice({
  sourceStatus,
  errorCode,
  indexedRevision,
  sourceRevision,
  indexStatus,
  subject = "context",
  pinned = false,
}: Pick<
  ArtifactCollection,
  "sourceStatus" | "indexedRevision" | "sourceRevision" | "indexStatus"
> & {
  errorCode: string | null;
  subject?: "context" | "application";
  pinned?: boolean;
}) {
  if (indexStatus === "current" && sourceStatus === "current") return null;
  const title =
    indexStatus === "failed"
      ? `${subject === "context" ? "Context" : "Application"} indexing failed`
      : pinned && sourceStatus === "current"
        ? "Viewing a pinned revision"
        : !pinned && sourceRevision && sourceRevision !== indexedRevision
          ? `${subject === "context" ? "Context" : "Application"} index is catching up`
          : `${subject === "context" ? "Context" : "Application"} source is ${repositoryStatusCopy[sourceStatus].toLowerCase()}`;
  const description = pinned
    ? `This link shows revision ${indexedRevision.slice(0, 7)}.`
    : indexStatus === "failed"
      ? "Showing the last completed index as a fallback."
      : sourceRevision && sourceRevision !== indexedRevision
        ? `Showing revision ${indexedRevision.slice(0, 7)} while ${sourceRevision.slice(0, 7)} finishes indexing.`
        : "Showing the last completed index as a fallback.";
  return (
    <Alert
      variant={indexStatus === "failed" ? "destructive" : "default"}
      role="status"
      className="my-4"
    >
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        {description}
        {errorCode ? (
          <span className="ml-2 font-mono text-xs">{errorCode}</span>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
