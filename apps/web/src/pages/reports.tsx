import { useState } from "react";
import { Link, Navigate } from "@tanstack/react-router";
import type { AbuseReport } from "@concord/contracts";
import * as concord from "@/api/generated/concord";
import { AdminNav } from "@/components/admin-nav";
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
  const session = concord.useGetApiSession(sessionOptions);
  const [reason, setReason] = useState("");
  const [status, setStatus] = useState("");
  const account = /^\d+$/.test(target);
  const title = account
    ? "Report account"
    : target === "workspace"
      ? "Report workspace"
      : "Report Story revision";
  useDocumentTitle(title);
  if (!account && target !== "workspace" && target !== "contribution")
    return <Navigate to="/" replace />;
  async function send() {
    setStatus("Sending");
    try {
      await concord.postApiReports({
        revision,
        reason: reason.trim(),
        ...(account
          ? { target: "account", contributor: Number(target) }
          : { target: target === "workspace" ? "workspace" : "contribution" }),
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
            Send report
          </Button>
        </>
      ) : null}
      {status ? <p role="status">{status}</p> : null}
    </main>
  );
}

function Report({
  report,
  refresh,
}: {
  report: AbuseReport;
  refresh: () => void;
}) {
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const { decision } = report;
  async function decide(
    outcome: NonNullable<AbuseReport["decision"]>["outcome"],
  ) {
    setPending(true);
    try {
      await concord.postApiAdminReportsReportIdDecision(report.id, {
        outcome,
        reason: reason.trim(),
      });
    } catch {
      setFailed(true);
    } finally {
      refresh();
      setPending(false);
    }
  }
  return (
    <article className="flex flex-col gap-3 border-b py-5 text-sm wrap-anywhere">
      <header>
        <h2 className="text-base font-semibold">Reported {report.target}</h2>
        <p className="text-muted-foreground">{report.targetId}</p>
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
      <p className="whitespace-pre-wrap">{report.reason}</p>
      <p className="text-xs text-muted-foreground">
        Reported by {report.reporterId} on{" "}
        {new Date(report.createdAt).toLocaleString()}
      </p>
      {decision ? (
        <div>
          <p>
            {decision.outcome === "upheld" ? "Upheld" : "Dismissed"} by{" "}
            {decision.actorId} on{" "}
            {new Date(decision.decidedAt).toLocaleString()}
          </p>
          <p className="whitespace-pre-wrap">{decision.reason}</p>
        </div>
      ) : (
        <>
          <Field>
            <FieldLabel htmlFor={report.id}>Decision reason</FieldLabel>
            <Textarea
              id={report.id}
              maxLength={2000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <div className="flex gap-2">
            <Button
              disabled={!reason.trim() || pending}
              onClick={() => void decide("upheld")}
            >
              Uphold
            </Button>
            <Button
              variant="outline"
              disabled={!reason.trim() || pending}
              onClick={() => void decide("dismissed")}
            >
              Dismiss
            </Button>
          </div>
          {failed ? (
            <p role="alert">
              Could not save your decision. Refresh the reports and try again.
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
  const scopes = concord.useGetApiAdminSuspensions({
    query: { gcTime: 0, retry: false, refetchInterval: 10000 },
  });
  const change = concord.usePostApiAdminSuspensions({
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
  if (scopes.isError) return <p role="alert">Could not load suspensions.</p>;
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
                    maxLength={500}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </Field>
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
      {change.isError && (
        <p role="alert">
          Could not save this change. Check the current status and try again.
        </p>
      )}
    </section>
  );
}

export function ReportsPage() {
  const [managing, setManaging] = useState(false);
  useDocumentTitle("Reports");
  const session = concord.useGetApiSession(sessionOptions);
  const allowed = Boolean(
    session.data?.user.isAdministrator && !session.data.impersonation,
  );
  const reports = concord.useGetApiAdminReports({
    query: {
      enabled: allowed,
      gcTime: 0,
      retry: false,
      refetchInterval: 10000,
    },
  });
  if (session.isPending) return null;
  if (!allowed) return <Navigate to="/" replace />;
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
      <p className="mt-2 text-sm text-muted-foreground">
        Decisions close reports. They do not change access or remove content.
      </p>
      <section className="max-w-2xl">
        {reports.isError ? (
          <p role="alert">Could not load reports.</p>
        ) : reports.isPending ? (
          <p>Loading reports…</p>
        ) : reports.data.length === 0 ? (
          <p>No reports yet.</p>
        ) : (
          reports.data.map((report) => (
            <Report
              key={report.id}
              report={report}
              refresh={() => void reports.refetch()}
            />
          ))
        )}
      </section>
    </main>
  );
}
