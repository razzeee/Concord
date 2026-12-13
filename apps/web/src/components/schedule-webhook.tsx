import { useState } from "react";
import * as concord from "@/api/generated/concord";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldLabel } from "@/components/ui/field";

type Props = { workspaceId: string; scheduleId: string };

export function ScheduleWebhook(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="rounded-md border p-3 text-xs"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">Webhook preview</summary>
      {open && <WebhookSettings {...props} />}
    </details>
  );
}

function WebhookSettings({ workspaceId, scheduleId }: Props) {
  const { data, refetch, error } =
    concord.useGetApiWorkspacesWorkspaceIdSchedulesScheduleIdWebhook(
      workspaceId,
      scheduleId,
      { query: { refetchInterval: 5000, gcTime: 0, retry: false } },
    );
  const [key, setKey] = useState<{ version: number; secret: string }>();
  const [draft, setDraft] = useState<{ version: number; text: string }>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  if (error) return <p role="alert">Could not load the webhook settings.</p>;
  if (!data) return <p>Loading webhook settings…</p>;
  const { version, configured, fields, preview } = data;
  const text = draft?.text ?? fields.join(", ");
  const stale = !!draft && draft.version !== version;
  const endpoint = new URL(
    concord.getPostApiWebhooksSchedulesWorkspaceIdScheduleIdPreviewUrl(
      workspaceId,
      scheduleId,
    ),
    window.location.origin,
  );
  async function change(action: "select" | "rotate" | "revoke") {
    setPending(true);
    setKey(undefined);
    setFailed(false);
    try {
      const result =
        await concord.postApiWorkspacesWorkspaceIdSchedulesScheduleIdWebhook(
          workspaceId,
          scheduleId,
          action === "select"
            ? {
                version,
                action,
                fields: text
                  .split(",")
                  .map((field) => field.trim())
                  .filter(Boolean),
              }
            : { version, action },
        );
      if (result.signingKey)
        setKey({ version: result.version, secret: result.signingKey });
      setDraft(undefined);
    } catch {
      setFailed(true);
    } finally {
      await refetch();
      setPending(false);
    }
  }
  return (
    <div className="mt-3 flex flex-col gap-3 wrap-anywhere">
      <p>
        Delivery is disabled. A signed sample replaces the last preview without
        starting a Run.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => change("rotate")}
        >
          {configured ? "Rotate key" : "Create signing key"}
        </Button>
        {configured && (
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => change("revoke")}
          >
            Revoke key
          </Button>
        )}
      </div>
      {key?.version === version && (
        <div className="grid gap-2 rounded-md bg-muted p-3">
          <p>Copy this signing key now. You cannot see it again.</p>
          <code className="select-all">{key.secret}</code>
          <Button size="sm" variant="outline" onClick={() => setKey(undefined)}>
            Hide key
          </Button>
        </div>
      )}
      {failed && (
        <p role="alert">
          Could not save changes. Check the fields and try again.
        </p>
      )}
      {configured && (
        <>
          <Field>
            <FieldLabel htmlFor="webhook-fields">Event fields</FieldLabel>
            <Input
              id="webhook-fields"
              placeholder="event, title"
              value={text}
              disabled={pending}
              onChange={(event) =>
                setDraft({ version, text: event.target.value })
              }
            />
            <p>
              Choose up to eight top-level fields, separated by commas. Only
              text, numbers and booleans reach the input. Text stops at 256
              characters. Credentials and Schedule settings are excluded.
            </p>
          </Field>
          {stale && (
            <p role="alert">
              Settings changed.{" "}
              <Button
                variant="link"
                size="sm"
                onClick={() => setDraft(undefined)}
              >
                Load current fields
              </Button>
            </p>
          )}
          <Button
            className="self-start"
            size="sm"
            disabled={pending || !draft || stale}
            onClick={() => change("select")}
          >
            Save fields
          </Button>
          <details>
            <summary className="cursor-pointer font-medium">
              How to send a signed sample
            </summary>
            <div className="mt-2 grid gap-2">
              <p>POST a JSON object with up to 32 fields and 64 KiB to:</p>
              <code className="select-all">{endpoint.href}</code>
              <p>
                Set X-Concord-Timestamp to Unix seconds within five minutes of
                now. Set X-Concord-Delivery to a unique ID of up to 128 letters,
                digits, underscores or hyphens.
              </p>
              <p>
                Set X-Concord-Signature to the lowercase hex HMAC-SHA256 of{" "}
                <code>timestamp.deliveryID.rawBody</code>. Use the signing key
                as text and include both periods.
              </p>
            </div>
          </details>
          {preview ? (
            <div
              className="grid gap-2 motion-safe:animate-in motion-safe:fade-in"
              key={preview.receivedAt}
            >
              <p className="font-medium">
                Redacted sample from{" "}
                {new Date(preview.receivedAt).toLocaleString()}
              </p>
              <pre className="rounded-md bg-muted p-2 whitespace-pre-wrap">
                {preview.sample}
              </pre>
              <p className="font-medium">Agent input</p>
              <pre className="rounded-md bg-muted p-2 whitespace-pre-wrap">
                {preview.input}
              </pre>
            </div>
          ) : (
            <p role="status">Waiting for a signed sample.</p>
          )}
        </>
      )}
    </div>
  );
}
