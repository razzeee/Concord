import { useState } from "react";
import { FederationBlocks } from "./federation-blocks";
import { FederationPause, useFederationPause } from "./federation-pause";
import { Link, Navigate } from "@tanstack/react-router";
import { idSchema, type AbuseReport } from "@werkli/contracts";
import * as werkli from "@/api/generated/werkli";
import { AdminNav } from "@/components/admin-nav";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api-client";
import {
  pagePad,
  pageTitle,
  sessionOptions,
  useDocumentTitle,
} from "@/lib/page-primitives";

export function ReportPage({
  revision,
  target,
}: {
  revision: string;
  target: string;
}) {
  const session = werkli.useGetApiSession(sessionOptions);
  const [reason, setReason] = useState("");
  const [status, setStatus] = useState("");
  const account = /^\d+$/.test(target);
  const reply = idSchema.safeParse(target).success;
  const title = reply
    ? "Report reply"
    : account
      ? "Report account"
      : target === "workspace"
        ? "Report workspace"
        : "Report Story revision";
  useDocumentTitle(title);
  if (!reply && !account && target !== "workspace" && target !== "contribution")
    return <Navigate to="/" replace />;
  async function send() {
    setStatus("Sending");
    try {
      await werkli.postApiReports({
        revision,
        reason: reason.trim(),
        ...(reply
          ? { target: "reply", commentId: target }
          : account
            ? { target: "account", contributor: Number(target) }
            : {
                target: target === "workspace" ? "workspace" : "contribution",
              }),
      });
      setReason("");
      setStatus("Report sent");
    } catch (error) {
      setStatus(
        error instanceof ApiError && error.status === 429
          ? "Wait a minute before sending another report."
          : "Could not send this report. Check that the revision is still public.",
      );
    }
  }
  return (
    <main className={`mx-auto flex max-w-xl flex-col gap-5 ${pagePad}`}>
      <h1 className={pageTitle}>{title}</h1>
      <p className="text-sm text-muted-foreground">
        Only system administrators can see your report and who sent it.
      </p>
      {session.isPending ? null : !session.data ? (
        <p>
          <Link className="underline" to="/login" target="_blank">
            Sign in
          </Link>{" "}
          in a new tab, then return here to report abuse.
        </p>
      ) : session.data.impersonation ? (
        <p>Stop impersonating this user to send a report.</p>
      ) : status !== "Report sent" ? (
        <>
          <Field>
            <FieldLabel htmlFor="reason">Reason</FieldLabel>
            <Textarea
              id="reason"
              rows={5}
              disabled={status === "Sending"}
              maxLength={2000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <Button
            className="self-start"
            disabled={!reason.trim() || status === "Sending"}
            onClick={() => void send()}
          >
            {status === "Sending" ? "Sending…" : "Send report"}
          </Button>
        </>
      ) : null}
      {status === "Report sent" ? (
        <p role="status">{status}</p>
      ) : status && status !== "Sending" ? (
        <p role="alert" className="text-sm text-destructive">
          {status}
        </p>
      ) : null}
    </main>
  );
}

function Report({
  report,
  refresh,
}: {
  report: AbuseReport;
  refresh: () => Promise<unknown>;
}) {
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState<
    NonNullable<AbuseReport["decision"]>["outcome"] | null
  >(null);
  const [failed, setFailed] = useState(false);
  const { decision } = report;
  async function decide(
    outcome: NonNullable<AbuseReport["decision"]>["outcome"],
  ) {
    setPending(outcome);
    setFailed(false);
    try {
      await werkli.postApiAdminReportsReportIdDecision(report.id, {
        outcome,
        reason: reason.trim(),
      });
    } catch {
      setFailed(true);
    } finally {
      await refresh();
      setPending(null);
    }
  }
  return (
    <article className="flex flex-col gap-3 border-b py-5 text-sm wrap-anywhere">
      <header className="flex flex-col items-start gap-1">
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">
            Reported{" "}
            {report.target === "contribution"
              ? "Story revision"
              : report.target}
          </h2>
          <Badge variant={decision ? "outline" : "secondary"}>
            {!decision
              ? "Needs review"
              : decision.outcome === "upheld"
                ? "Upheld"
                : "Dismissed"}
          </Badge>
        </div>
        <code className="text-xs text-muted-foreground">{report.targetId}</code>
        {report.publicUrl ? (
          <a
            className="underline"
            href={report.publicUrl}
            target="_blank"
            rel="noreferrer"
          >
            View public revision
          </a>
        ) : (
          <p className="text-muted-foreground">Revision no longer public</p>
        )}
      </header>
      <div className="border-s-2 ps-3">
        <p className="leading-6 whitespace-pre-wrap">{report.reason}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          Reported by <code>{report.reporterId}</code> on{" "}
          {new Date(report.createdAt).toLocaleString()}
        </p>
      </div>
      {decision ? (
        <div role="status" className="rounded-md bg-muted p-3">
          <p className="whitespace-pre-wrap">{decision.reason}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {decision.outcome === "upheld" ? "Upheld" : "Dismissed"} by{" "}
            {decision.actorId} on{" "}
            {new Date(decision.decidedAt).toLocaleString()}
          </p>
        </div>
      ) : (
        <>
          <Field>
            <FieldLabel htmlFor={report.id}>Decision reason</FieldLabel>
            <Textarea
              id={report.id}
              disabled={!!pending}
              maxLength={2000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <div className="flex gap-2">
            <Button
              disabled={!reason.trim() || !!pending}
              onClick={() => void decide("upheld")}
            >
              {pending === "upheld" ? "Upholding…" : "Uphold"}
            </Button>
            <Button
              variant="outline"
              disabled={!reason.trim() || !!pending}
              onClick={() => void decide("dismissed")}
            >
              {pending === "dismissed" ? "Dismissing…" : "Dismiss"}
            </Button>
          </div>
          {failed ? (
            <p role="alert" className="text-destructive">
              Could not save your decision. Check the report and try again.
            </p>
          ) : null}
        </>
      )}
    </article>
  );
}

function Suspensions({ refresh }: { refresh: () => void }) {
  const [filter, setFilter] = useState("");
  const [editing, setEditing] = useState("");
  const [reason, setReason] = useState("");
  const scopes = werkli.useGetApiAdminSuspensions({
    query: { gcTime: 0, retry: false, refetchInterval: 10000 },
  });
  const change = werkli.usePostApiAdminSuspensions({
    mutation: {
      gcTime: 0,
      onSuccess: () => {
        setEditing("");
        setReason("");
        refresh();
      },
      onSettled: async () => {
        await scopes.refetch();
      },
    },
  });
  if (scopes.isError)
    return (
      <div role="alert">
        Could not load suspensions.{" "}
        <Button variant="outline" onClick={() => void scopes.refetch()}>
          Retry
        </Button>
      </div>
    );
  if (scopes.isPending) return <p>Loading suspensions…</p>;
  const organizations = new Map(
    scopes.data
      .filter((item) => item.scope === "organization")
      .map((item) => [item.id, item]),
  );
  const matches = scopes.data.filter((item) =>
    `${item.name} ${item.id}`
      .toLowerCase()
      .includes(filter.trim().toLowerCase()),
  );
  return (
    <section className="my-5 max-w-2xl text-sm" aria-label="Suspensions">
      <Field>
        <FieldLabel htmlFor="scope-filter">
          Find a workspace or organization
        </FieldLabel>
        <Input
          id="scope-filter"
          type="search"
          placeholder="Name or ID"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
      </Field>
      {matches.length === 0 && (
        <p className="mt-3">No matching workspaces or organizations.</p>
      )}
      {matches.map(({ id, scope, name, suspended, organizationId }) => {
        const owner = organizationId && organizations.get(organizationId);
        const key = `${scope}:${id}:${suspended}`;
        return (
          <article
            key={key}
            className="flex flex-col gap-3 border-b py-4 wrap-anywhere"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="font-semibold">{name}</h2>
                <p className="text-muted-foreground">
                  {scope === "workspace" ? "Workspace" : "Organization"}
                  {owner && ` in ${owner.name}`}
                  {suspended && " · Suspended"}
                </p>
                <p className="text-xs text-muted-foreground">{id}</p>
              </div>
              {editing !== key && (
                <Button
                  variant="outline"
                  disabled={change.isPending}
                  onClick={() => {
                    change.reset();
                    setEditing(key);
                    setReason("");
                  }}
                >
                  {suspended ? "Restore" : "Suspend"} {scope}
                </Button>
              )}
            </div>
            {owner && owner.suspended && (
              <p>
                The organization is suspended. Its workspaces remain unavailable
                until you restore it.
              </p>
            )}
            {editing === key && (
              <>
                <p>
                  {suspended
                    ? "Restoration keeps current permissions. Withdrawn publications, revoked grants and paused schedules stay that way."
                    : `Suspending this ${scope} blocks access, stops work, revokes tokens and runner grants, and withdraws public revisions${scope === "organization" ? " in all its workspaces" : ""}.`}
                </p>
                <Field>
                  <FieldLabel htmlFor="suspension-reason">Reason</FieldLabel>
                  <Textarea
                    id="suspension-reason"
                    disabled={change.isPending}
                    maxLength={500}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </Field>
                {change.isError && (
                  <p role="alert" className="text-destructive">
                    Could not save this change. Check the current status and try
                    again.
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant={suspended ? "default" : "destructive"}
                    disabled={!reason.trim() || change.isPending}
                    onClick={() =>
                      change.mutate({
                        data: {
                          scope,
                          id,
                          suspended: !suspended,
                          reason: reason.trim(),
                        },
                      })
                    }
                  >
                    {suspended ? "Confirm restoration" : "Confirm suspension"}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={change.isPending}
                    onClick={() => setEditing("")}
                  >
                    Cancel
                  </Button>
                </div>
              </>
            )}
          </article>
        );
      })}
    </section>
  );
}

export function ReportsPage() {
  const [blocksOpen, setBlocksOpen] = useState(false);
  const [managing, setManaging] = useState(false);
  const [openOnly, setOpenOnly] = useState(false);
  useDocumentTitle("Reports");
  const session = werkli.useGetApiSession(sessionOptions);
  const allowed = Boolean(
    session.data?.user.isAdministrator && !session.data.impersonation,
  );
  const reports = werkli.useGetApiAdminReports({
    query: {
      enabled: allowed,
      gcTime: 0,
      retry: false,
      refetchInterval: 10000,
    },
  });
  const pause = useFederationPause(undefined, allowed);
  if (session.isPending) return null;
  if (!allowed) return <Navigate to="/" replace />;
  const openCount = reports.data?.filter((report) => !report.decision).length;
  return (
    <main className={`mx-auto max-w-5xl ${pagePad}`}>
      <AdminNav showSystemSettings />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className={pageTitle}>Reports</h1>
        <Button
          variant="outline"
          aria-expanded={managing}
          onClick={() => setManaging(!managing)}
        >
          Manage suspensions
        </Button>
      </div>
      {managing && <Suspensions refresh={() => void reports.refetch()} />}
      <FederationPause query={pause} />
      <details
        className="my-4 max-w-2xl text-sm"
        onToggle={(event) => setBlocksOpen(event.currentTarget.open)}
      >
        <summary className="cursor-pointer font-medium">
          Installation blocks
        </summary>
        <p className="my-3 text-muted-foreground">
          Block a remote actor or an exact domain across all workspaces.
        </p>
        {blocksOpen && <FederationBlocks />}
      </details>
      <p className="mt-2 text-sm text-muted-foreground">
        Decisions close reports. They do not change access or remove content.
      </p>
      <section className="mt-5 max-w-2xl">
        {reports.isSuccess && reports.data.length > 0 && (
          <div className="flex gap-2 border-b pb-3">
            <Button
              variant="filter"
              aria-pressed={!openOnly}
              onClick={() => setOpenOnly(false)}
            >
              All ({reports.data.length})
            </Button>
            <Button
              variant="filter"
              aria-pressed={openOnly}
              onClick={() => setOpenOnly(true)}
            >
              Needs review ({openCount})
            </Button>
          </div>
        )}
        {reports.isError ? (
          <div role="alert">
            Could not load reports.{" "}
            <Button variant="outline" onClick={() => void reports.refetch()}>
              Retry
            </Button>
          </div>
        ) : reports.isPending ? (
          <p>Loading reports…</p>
        ) : reports.data.length === 0 ? (
          <p>No reports yet.</p>
        ) : openOnly && !openCount ? (
          <p className="py-5 text-sm" role="status">
            No reports need review.
          </p>
        ) : (
          reports.data
            .filter((report) => !openOnly || !report.decision)
            .map((report) => (
              <Report
                key={report.id}
                report={report}
                refresh={() => reports.refetch()}
              />
            ))
        )}
      </section>
    </main>
  );
}
