import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { addPenpotSourceSchema, savePenpotConnectionSchema } from "@concord/contracts";
import type { PenpotConnection, PenpotSource, PenpotSnapshotMetadata, Workspace } from "@concord/contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type Request = <T>(path: string, init?: RequestInit) => Promise<T>;
const statusLabels = { current: "Current", stale: "Stale", unavailable: "Unavailable", failed: "Failed" };

export function PenpotArea({ workspace, request }: { workspace: Workspace; request: Request }) {
  const base = `/api/workspaces/${workspace.id}/penpot`;
  const connection = useQuery({ queryKey: [base], queryFn: () => request<{ connection: PenpotConnection | null }>(base), refetchInterval: 10_000 });
  const sources = useQuery({ queryKey: [base, "sources"], queryFn: () => request<{ sources: PenpotSource[] }>(`${base}/sources`), refetchInterval: 10_000 });
  return <div className="mt-8 flex min-w-0 flex-col gap-8 wrap-anywhere">
    <Card className="min-w-0 rounded-sm border-0 border-t-4 border-t-primary bg-card">
      <CardHeader><CardTitle><h2 className="font-heading text-3xl">Penpot connection</h2></CardTitle><CardDescription>Imported design evidence. Product context remains in your context repository.</CardDescription></CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-5">
        {connection.isPending ? <p role="status">Loading Penpot connection...</p> : null}
        {connection.isError ? <Failure title="Could not load Penpot connection" retry={() => void connection.refetch()} /> : null}
        {connection.data ? <>
          {connection.data.connection ? <div><Badge variant={connection.data.connection.status === "current" ? "default" : "destructive"}>{statusLabels[connection.data.connection.status]}</Badge><p className="mt-3">{connection.data.connection.account.name}</p><p className="font-mono text-xs">{connection.data.connection.baseUrl}</p>{connection.data.connection.errorCode ? <p className="mt-2 text-sm">{connection.data.connection.errorCode.replaceAll("_", " ")}</p> : null}</div> : <p>No Penpot connection. A workspace owner can connect an instance.</p>}
          {workspace.role === "owner" ? <ConnectionControls base={base} connection={connection.data.connection} request={request} /> : <p className="text-sm text-muted-foreground">Only workspace owners can manage Penpot.</p>}
        </> : null}
      </CardContent>
    </Card>
    <section aria-labelledby="penpot-sources-heading" className="flex min-w-0 flex-col gap-5">
      <h2 id="penpot-sources-heading" className="font-heading text-2xl">Design sources</h2>
      <p className="text-sm text-muted-foreground">Synchronization retains prior snapshots for evidence. Stale sources may have newer changes; unavailable or failed sources still retain earlier imports.</p>
      {sources.isPending ? <p role="status">Loading design sources...</p> : null}
      {sources.isError ? <Failure title="Could not load design sources" retry={() => void sources.refetch()} /> : null}
      {sources.data?.sources.length === 0 ? <Empty><EmptyHeader><EmptyTitle>No design sources</EmptyTitle><EmptyDescription>An owner can add a Penpot file UUID after connecting an instance.</EmptyDescription></EmptyHeader></Empty> : null}
      {sources.data?.sources.map((source) => <Source key={source.id} base={base} source={source} owner={workspace.role === "owner"} request={request} />)}
    </section>
  </div>;
}

function Failure({ title, retry }: { title: string; retry?: () => void }) {
  return <Alert variant="destructive"><AlertTitle>{title}</AlertTitle><AlertDescription><p>Check access and service availability, then try again.</p>{retry ? <Button variant="outline" className="mt-3 w-fit" onClick={retry}>Retry</Button> : null}</AlertDescription></Alert>;
}

function ConnectionControls({ base, connection, request }: { base: string; connection: PenpotConnection | null; request: Request }) {
  const client = useQueryClient();
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? "");
  const [token, setToken] = useState("");
  const [fileId, setFileId] = useState("");
  const [callback, setCallback] = useState("");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function act(action: "test" | "save" | "add" | "webhook") {
    if (busy) return;
    setMessage(""); setError("");
    const credentials = savePenpotConnectionSchema.safeParse({ baseUrl, token });
    if ((action === "test" || action === "save") && !credentials.success) { setError("Enter an HTTP(S) instance URL without credentials, query or fragment, and an access token."); return; }
    if (action === "add" && !addPenpotSourceSchema.safeParse({ fileId }).success) { setError("Enter a valid Penpot file UUID."); return; }
    setBusy(action);
    if (action === "save" || action === "webhook") setCallback("");
    // Secrets bypass the query/mutation cache and live only in this workspace's mounted form.
    try {
      if (action === "test") {
        const result = await request<{ account: { name: string } }>(`${base}/test`, { method: "POST", body: JSON.stringify(credentials.data) });
        setMessage(`Connected as ${result.account.name}. Credentials have not been saved.`);
      } else if (action === "save") {
        await request(base, { method: "PUT", body: JSON.stringify(credentials.data) });
        setToken(""); setMessage("Connection saved. Any previous callback URL is now invalid.");
        await client.invalidateQueries({ queryKey: [base] });
      } else if (action === "add") {
        await request(`${base}/sources`, { method: "POST", body: JSON.stringify({ fileId }) });
        setFileId(""); setMessage("File added. Synchronization requested.");
        await client.invalidateQueries({ queryKey: [base, "sources"] });
      } else {
        const result = await request<{ url: string }>(`${base}/webhook`, { method: "POST", cache: "no-store" });
        setCallback(result.url); setMessage("New callback URL generated. The previous URL is invalid.");
      }
    } catch {
      setError(`${action === "test" ? "Connection test" : action === "save" ? "Connection save" : action === "add" ? "Adding file" : "Callback generation"} failed. Check access and service availability, then retry.`);
    } finally { setBusy(""); }
  }
  return <div className="flex min-w-0 flex-col gap-6">
    <form onSubmit={(event) => { event.preventDefault(); void act("save"); }}>
      <FieldGroup>
        <Field><FieldLabel htmlFor="penpot-url">Instance URL</FieldLabel><Input id="penpot-url" type="url" required maxLength={2048} value={baseUrl} onChange={(event) => { setBaseUrl(event.target.value); setMessage(""); }} disabled={Boolean(busy)} placeholder="https://design.example" /></Field>
        <Field><FieldLabel htmlFor="penpot-token">Access token</FieldLabel><Input id="penpot-token" type="password" autoComplete="off" required maxLength={4096} value={token} onChange={(event) => { setToken(event.target.value); setMessage(""); }} disabled={Boolean(busy)} /></Field>
        <p className="text-sm text-muted-foreground">Tokens are stored encrypted on the server and never shown again. Enter a token to test or replace the connection.</p>
        <div className="flex flex-wrap gap-3"><Button type="button" variant="outline" disabled={Boolean(busy)} onClick={() => void act("test")}>{busy === "test" ? "Testing..." : "Test connection"}</Button><Button type="submit" disabled={Boolean(busy)}>{busy === "save" ? "Saving..." : "Save connection"}</Button></div>
      </FieldGroup>
    </form>
    <Alert><AlertTitle>Callback URL is a secret</AlertTitle><AlertDescription>Generate it only when ready to configure Penpot. It is shown once and is not stored in this browser. Rotating the callback or re-saving the connection invalidates the old callback URL. Keep it out of logs and shared documents.</AlertDescription></Alert>
    {connection ? <>
      <Button className="w-fit" variant="outline" disabled={Boolean(busy)} onClick={() => void act("webhook")}>{busy === "webhook" ? "Generating..." : "Generate new callback URL"}</Button>
      {callback ? <FieldGroup><Field><FieldLabel htmlFor="penpot-callback">One-time callback URL</FieldLabel><Textarea id="penpot-callback" readOnly value={callback} autoComplete="off" spellCheck={false} className="min-w-0 break-all" /></Field><Button className="w-fit" variant="outline" onClick={() => setCallback("")}>Hide callback URL</Button></FieldGroup> : null}
      <form onSubmit={(event) => { event.preventDefault(); void act("add"); }}><FieldGroup><Field><FieldLabel htmlFor="penpot-file">File UUID</FieldLabel><Input id="penpot-file" value={fileId} onChange={(event) => setFileId(event.target.value.trim())} required disabled={Boolean(busy)} /></Field><Button className="w-fit" type="submit" disabled={Boolean(busy)}>{busy === "add" ? "Adding..." : "Add file"}</Button></FieldGroup></form>
    </> : null}
    {message ? <p role="status" className="text-sm">{message}</p> : null}
    {error ? <Alert variant="destructive"><AlertTitle>Penpot request failed</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
  </div>;
}

function Source({ base, source, owner, request }: { base: string; source: PenpotSource; owner: boolean; request: Request }) {
  const client = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [queued, setQueued] = useState(false);
  const snapshots = useQuery({ queryKey: [base, "sources", source.id, "snapshots", source.currentSnapshotId], queryFn: () => request<{ snapshots: PenpotSnapshotMetadata[] }>(`${base}/sources/${source.id}/snapshots`), refetchInterval: 10_000 });
  async function synchronize() {
    setPending(true); setError(false); setQueued(false);
    try {
      await request(`${base}/sources/${source.id}/synchronize`, { method: "POST" });
      setQueued(true);
      await client.invalidateQueries({ queryKey: [base, "sources"] });
    } catch { setError(true); } finally { setPending(false); }
  }
  return <Card className="min-w-0 rounded-sm" aria-label={`Design source ${source.name}`}>
    <CardHeader><CardTitle><h3 className="font-heading text-2xl">{source.name}</h3></CardTitle><CardDescription>{source.fileId}</CardDescription><div className="flex flex-wrap gap-3"><Badge variant={source.status === "current" ? "default" : source.status === "stale" ? "outline" : "destructive"}>{statusLabels[source.status]}</Badge></div></CardHeader>
    <CardContent className="flex min-w-0 flex-col gap-4">
      {source.sourceUrl ? <SourceLink url={source.sourceUrl}>Open file in Penpot</SourceLink> : null}
      <p className="text-sm text-muted-foreground">{source.synchronizedAt ? `Last synchronized ${new Date(source.synchronizedAt).toLocaleString()}` : "Not yet synchronized"}</p>
      {source.errorCode ? <Alert variant="destructive"><AlertTitle>Synchronization needs attention</AlertTitle><AlertDescription>{source.errorCode.replaceAll("_", " ")}. Prior snapshots remain available.</AlertDescription></Alert> : null}
      {owner ? <Button className="w-fit" variant="outline" disabled={pending} onClick={() => void synchronize()}>{pending ? "Requesting synchronization..." : source.status === "failed" || source.status === "unavailable" ? "Retry synchronization" : "Synchronize now"}</Button> : null}
      {queued ? <p role="status">Synchronization requested. Source status refreshes automatically.</p> : null}
      {error ? <Failure title="Could not request synchronization" retry={() => void synchronize()} /> : null}
      <h4 className="font-heading text-xl">Retained snapshots</h4>
      {snapshots.isPending ? <p role="status">Loading snapshots...</p> : null}
      {snapshots.isError ? <Failure title="Could not load snapshots" retry={() => void snapshots.refetch()} /> : null}
      {snapshots.data?.snapshots.length === 0 ? <p className="text-sm text-muted-foreground">No snapshots imported yet.</p> : null}
      {snapshots.data?.snapshots.map((snapshot) => <details key={snapshot.id} className="min-w-0 border-t pt-4"><summary className="cursor-pointer text-sm">{revisionLabel(snapshot.sourceRevision)}{snapshot.id === source.currentSnapshotId ? " / Current snapshot" : " / Prior snapshot"} / {new Date(snapshot.createdAt).toLocaleString()}</summary><dl className="my-4 grid min-w-0 gap-3 text-xs">{[["Snapshot ID", snapshot.id], ["External snapshot ID", snapshot.externalSnapshotId ?? "Live file import"], ["Checksum", snapshot.checksum]].map(([label, value]) => <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="font-mono">{value}</dd></div>)}</dl><SourceLink url={snapshot.sourceUrl}>Open snapshot source in Penpot</SourceLink><ul className="mt-4 flex min-w-0 flex-col gap-4">{snapshot.objects.map((object, index) => <li key={`${object.kind}-${object.id}-${index}`} className="border-l-2 border-primary pl-3"><Badge variant="outline">{object.kind}</Badge><p className="mt-2"><SourceLink url={object.sourceUrl}>{object.name}</SourceLink></p><p className="font-mono text-xs">ID: {object.id}</p>{object.pageId ? <p className="font-mono text-xs">Page: {object.pageId}</p> : null}</li>)}</ul>{snapshot.objects.length === 0 ? <p>No supported objects in this snapshot.</p> : null}</details>)}
    </CardContent>
  </Card>;
}

function revisionLabel(raw: string) {
  try {
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value) && Number.isSafeInteger(value[0]) && value[0] >= 0 && Number.isSafeInteger(value[1]) && value[1] >= 0) return `Revision ${value[0]} / version ${value[1]}`;
  } catch { /* Unknown revision encodings remain opaque. */ }
  return "Imported revision";
}

function SourceLink({ url, children }: { url: string; children: React.ReactNode }) {
  try {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) return <span>{children}</span>;
  } catch { return <span>{children}</span>; }
  return <a href={url} target="_blank" rel="noopener noreferrer" className="wrap-anywhere text-sm">{children}</a>;
}
