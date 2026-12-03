import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as concord from "@/api/generated/concord";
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

export function DeliveryIssues({ workspaceId, canEdit, data }: {
  workspaceId: string; canEdit: boolean; data: DeliveryPullRequests;
}) {
  const client = useQueryClient();
  const [issueUrl, setUrl] = useState("");
  const [revision, setRevision] = useState("");
  const delivery = data.delivery;
  const refresh = () => client.invalidateQueries({
    queryKey: concord.getGetApiWorkspacesWorkspaceIdPullRequestsQueryKey(workspaceId, { delivery: "true" }),
  });
  const link = concord.usePostApiWorkspacesWorkspaceIdDeliveryIssueLinks({ mutation: {
    onSuccess: () => {
      setUrl("");
      setRevision("");
      return refresh();
    },
  } });
  const unlink = concord.useDeleteApiWorkspacesWorkspaceIdDeliveryIssueLinksLinkId({ mutation: { onSuccess: refresh } });
  const pending = link.isPending || unlink.isPending;
  const error = link.error ?? unlink.error;
  function submitLink() {
    if (!delivery?.source) return;
    unlink.reset();
    const value = revision.trim();
    link.mutate({ workspaceId, data: { ...delivery.source, issueUrl: issueUrl.trim(),
      target: commitShaSchema.safeParse(value).success ? { commit: value } : { tag: value } } });
  }
  if (!delivery) return null;
  return <Card>
    <CardHeader><CardTitle>Linked issues</CardTitle><CardDescription>Sentry and GlitchTip links stay with the commit they were reported against.</CardDescription></CardHeader>
    <CardContent className="flex flex-col gap-4">
      {delivery.issueLinks.length ? <ul className="flex flex-col gap-3">{delivery.issueLinks.map(issue =>
        <li key={issue.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <div className="min-w-0"><IssueAnchor issue={issue} />
            <p className="break-all text-xs text-muted-foreground">{issue.repository} · {issue.tag && `${issue.tag} · `}<code title={issue.revision}>{issue.revision}</code></p>
          </div>
          {canEdit && <Button variant="outline" size="sm" disabled={pending} onClick={() => {
            link.reset();
            unlink.mutate({ workspaceId, linkId: issue.id });
          }}>Unlink</Button>}
        </li>)}</ul> : <p className="text-sm text-muted-foreground">No issues linked.</p>}
      {canEdit && delivery.source && <form onSubmit={event => { event.preventDefault(); submitLink(); }}>
        <FieldGroup>
          <Field><FieldLabel htmlFor="delivery-issue-url">Sentry or GlitchTip issue URL</FieldLabel>
            <Input required type="url" id="delivery-issue-url" placeholder="https://errors.example.org/issues/123/" value={issueUrl} onChange={event => setUrl(event.target.value)} /></Field>
          <Field><FieldLabel htmlFor="delivery-revision">Full commit SHA or release tag</FieldLabel>
            <Input required id="delivery-revision" list="delivery-pr-heads" value={revision} onChange={event => setRevision(event.target.value)} />
            <datalist id="delivery-pr-heads">{data.pullRequests.filter(pr => pr.headSha).map(pr => <option key={pr.number} value={pr.headSha!}>PR #{pr.number}: {pr.title}</option>)}</datalist></Field>
          <Button className="self-start" type="submit" disabled={pending}>Link issue</Button>
        </FieldGroup>
      </form>}
      {error && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
    </CardContent>
  </Card>;
}
