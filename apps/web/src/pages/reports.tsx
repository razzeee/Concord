import { useState } from "react";
import { Link, Navigate } from "@tanstack/react-router";
import type { AbuseReport } from "@concord/contracts";
import * as concord from "@/api/generated/concord";
import { AdminNav } from "@/components/admin-nav";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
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

export function ReportsPage() {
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
      <h1 className={pageTitle}>Reports</h1>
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
