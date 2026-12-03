import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { commitShaSchema, type CommitStatus, type DeliveryIssue, type DeliveryPullRequests } from "@concord/contracts";
import { Button } from "./components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./components/ui/card";
import { Field, FieldGroup, FieldLabel } from "./components/ui/field";
import { Input } from "./components/ui/input";

type Delivery = NonNullable<DeliveryPullRequests["delivery"]>;
type PullRequest = DeliveryPullRequests["pullRequests"][number];
const labels: Record<CommitStatus, string> = {
  none: "No status reported", unknown: "Unknown status", unavailable: "Status fetch failed",
  success: "Passed", failure: "Failed", error: "Error", pending: "Pending", warning: "Warning",
};

function IssueAnchor({ issue }: { issue: DeliveryIssue }) {
  const url = new URL(issue.issueUrl);
  return <a className="break-all underline" href={issue.issueUrl} target="_blank" rel="noreferrer">{url.host}{url.pathname}</a>;
}

export function DeliveryRevision({ pr, delivery }: { pr: PullRequest; delivery?: Delivery }) {
  if (!delivery) return null;
  const issues = delivery.issueLinks.filter(link => link.connectionId === delivery.source?.connectionId
    && link.sourceGeneration === delivery.source.sourceGeneration && (link.revision === pr.headSha || link.revision === pr.mergeSha));
  return <div className="flex flex-col gap-1 text-xs">
    <p>CI: {labels[pr.commitStatus ?? "unknown"]}{pr.headSha && <> · <code title={pr.headSha}>{pr.headSha.slice(0, 12)}</code></>}</p>
    {issues.map(issue => <p key={issue.id}>{issue.revision === pr.headSha ? "Head" : "Merge"} issue: <IssueAnchor issue={issue} /></p>)}
  </div>;
}

export function DeliveryIssues({ workspaceId, canEdit, data, api }: {
  workspaceId: string; canEdit: boolean; data: DeliveryPullRequests;
  api: <T>(path: string, init?: RequestInit) => Promise<T>;
}) {
  const client = useQueryClient();
  const [issueUrl, setUrl] = useState("");
  const [revision, setRevision] = useState("");
  const delivery = data.delivery;
  const base = `/api/workspaces/${workspaceId}/delivery/issue-links`;
  const mutation = useMutation({
    mutationFn: async (remove: string | null) => {
      if (remove) return api(`${base}/${remove}`, { method: "DELETE" });
      const value = revision.trim();
      return api(base, { method: "POST", body: JSON.stringify({ ...delivery?.source, issueUrl: issueUrl.trim(),
        target: commitShaSchema.safeParse(value).success ? { commit: value } : { tag: value } }) });
    },
    onSuccess: async (_, removed) => {
      if (!removed) { setUrl(""); setRevision(""); }
      await client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "pull-requests", "delivery"] });
    },
  });
  if (!delivery) return null;
  return <Card>
    <CardHeader><CardTitle>Linked issues</CardTitle><CardDescription>Sentry and GlitchTip links stay with the commit they were reported against.</CardDescription></CardHeader>
    <CardContent className="flex flex-col gap-4">
      {delivery.issueLinks.length ? <ul className="flex flex-col gap-3">{delivery.issueLinks.map(issue =>
        <li key={issue.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <div className="min-w-0"><IssueAnchor issue={issue} />
            <p className="break-all text-xs text-muted-foreground">{issue.repository} · {issue.tag && `${issue.tag} · `}<code title={issue.revision}>{issue.revision}</code></p>
          </div>
          {canEdit && <Button variant="outline" size="sm" disabled={mutation.isPending} onClick={() => mutation.mutate(issue.id)}>Unlink</Button>}
        </li>)}</ul> : <p className="text-sm text-muted-foreground">No issues linked.</p>}
      {canEdit && delivery.source && <form onSubmit={event => { event.preventDefault(); mutation.mutate(null); }}>
        <FieldGroup>
          <Field><FieldLabel htmlFor="delivery-issue-url">Sentry or GlitchTip issue URL</FieldLabel>
            <Input required type="url" id="delivery-issue-url" placeholder="https://errors.example.org/issues/123/" value={issueUrl} onChange={event => setUrl(event.target.value)} /></Field>
          <Field><FieldLabel htmlFor="delivery-revision">Full commit SHA or release tag</FieldLabel>
            <Input required id="delivery-revision" list="delivery-pr-heads" value={revision} onChange={event => setRevision(event.target.value)} />
            <datalist id="delivery-pr-heads">{data.pullRequests.filter(pr => pr.headSha).map(pr => <option key={pr.number} value={pr.headSha!}>PR #{pr.number}: {pr.title}</option>)}</datalist></Field>
          <Button className="self-start" type="submit" disabled={mutation.isPending}>Link issue</Button>
        </FieldGroup>
      </form>}
      {mutation.isError && <p role="alert" className="text-sm text-destructive">{mutation.error.message}</p>}
    </CardContent>
  </Card>;
}
