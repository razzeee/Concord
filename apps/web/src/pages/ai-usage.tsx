import { useState } from "react";
import { Link } from "@tanstack/react-router";
import type { AiUsageResponse, AiUsageKind } from "@concord/contracts";
import { useGetApiWorkspacesWorkspaceIdAiUsage, useGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdUsage } from "@/api/generated/concord";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { RequestErrorAlert } from "@/lib/page-primitives";

const kindLabels: Record<AiUsageKind, string> = {
  analysis: "Analysis session", workbench: "Workbench thread", code_review: "Code review",
  implementation: "Implementation", mockup: "Design mockup",
};
const usd = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 10 });

function reported(value: number | null, missing: number, currency = false) {
  if (value === null) return "Not reported";
  const formatted = currency ? usd.format(value) : value.toLocaleString();
  return missing ? `${formatted} (${missing} ${missing === 1 ? "call" : "calls"} unreported)` : formatted;
}

function UsageFigures({ totals }: { totals: AiUsageResponse["totals"] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
      {[
        ["Provider calls", totals.calls.toLocaleString()],
        ["Input tokens", reported(totals.inputTokens, totals.missingInput)],
        ["Output tokens", reported(totals.outputTokens, totals.missingOutput)],
        ["Cost (USD)", reported(totals.costUsd, totals.missingCost, true)],
      ].map(([label, value]) => (
        <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="font-medium tabular-nums">{value}</dd></div>
      ))}
    </dl>
  );
}

export function AiUsagePanel({ workspaceId, canViewWorkspace, canReadSessions = false, runId, active = false }: {
  workspaceId: string; canViewWorkspace?: boolean; canReadSessions?: boolean; runId?: string; active?: boolean;
}) {
  const [personal, setPersonal] = useState(false);
  const canViewBotUsage = Boolean(runId) || canViewWorkspace;
  const scope = canViewBotUsage && !personal ? "workspace_bot" : "user_agent";
  const refetchInterval = active ? 5_000 : false;
  const workspaceUsage = useGetApiWorkspacesWorkspaceIdAiUsage(workspaceId, { scope }, {
    query: { enabled: !runId, refetchInterval },
  });
  const sessionUsage = useGetApiWorkspacesWorkspaceIdAnalysisSessionsSessionIdUsage(workspaceId, runId ?? "", { scope }, {
    query: { enabled: Boolean(runId), refetchInterval },
  });
  const usage = runId ? sessionUsage : workspaceUsage;
  return (
    <section className="flex flex-col gap-4" aria-label="AI usage">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">{runId ? "Session usage" : "AI usage"}</h2>
          <p className="text-sm text-muted-foreground">Provider-reported usage for {scope === "user_agent" ? "your personal agents" : "workspace bots"}.</p>
        </div>
        {canViewBotUsage ? (
          <NativeSelect aria-label="Agent usage scope" value={scope} onChange={event => setPersonal(event.target.value === "user_agent")}>
            <NativeSelectOption value="workspace_bot">Workspace bots</NativeSelectOption>
            <NativeSelectOption value="user_agent">My personal agents</NativeSelectOption>
          </NativeSelect>
        ) : null}
      </header>
      {usage.isError ? <RequestErrorAlert error={usage.error} /> : null}
      {usage.isPending ? <p role="status">Loading usage...</p> : null}
      {usage.data?.totals.calls === 0 ? <p className="text-sm text-muted-foreground">No provider calls recorded for this scope.</p> : null}
      {usage.data && usage.data.totals.calls > 0 ? <UsageFigures totals={usage.data.totals} /> : null}
      {!runId && usage.data?.runs.length ? (
        <div>
          <h3 className="font-semibold">Recent runs</h3>
          <p className="text-sm text-muted-foreground">Showing the latest 50 runs with recorded provider calls.</p>
          <ul className="mt-3 divide-y">
            {usage.data.runs.map(run => (
              <li key={`${run.kind}:${run.runId}`} className="flex flex-col gap-2 py-3">
                <div>
                  <p className="font-medium">
                    {run.kind === "analysis" && canReadSessions ? (
                      <Link className="text-primary underline" to="/workspaces/$workspaceId/sessions/$sessionId" params={{ workspaceId, sessionId: run.runId }}>
                        {kindLabels[run.kind]}
                      </Link>
                    ) : kindLabels[run.kind]}{" "}
                    <time className="text-sm text-muted-foreground" dateTime={run.lastCallAt}>{new Date(run.lastCallAt).toLocaleString()}</time>
                  </p>
                  <p className="break-all text-xs text-muted-foreground">{run.models.join(", ")} · {run.runId}</p>
                </div>
                <UsageFigures totals={run} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
