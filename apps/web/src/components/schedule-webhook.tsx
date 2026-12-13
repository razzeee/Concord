import { useState } from "react";
import type { ScheduleWebhookChange } from "@concord/contracts";
import * as concord from "@/api/generated/concord";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldLabel } from "@/components/ui/field";

type Props = {
  workspaceId: string;
  scheduleId: string;
  scheduleActive: boolean;
};

export function ScheduleWebhook(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="rounded-md border p-3 text-xs"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">Webhook delivery</summary>
      {open && <WebhookSettings {...props} />}
    </details>
  );
}

function WebhookSettings({ workspaceId, scheduleId, scheduleActive }: Props) {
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
  const {
    version,
    configured,
    fields,
    preview,
    approval,
    active,
    receipts,
    disabledTools,
  } = data;
  const text = draft?.text ?? fields.join(", ");
  const stale = !!draft && draft.version !== version;
  const endpoint = new URL(
    concord.getPostApiWebhooksSchedulesWorkspaceIdScheduleIdPreviewUrl(
      workspaceId,
      scheduleId,
    ),
    window.location.origin,
  );
  const delivery = new URL(
    concord.getPostApiWebhooksSchedulesWorkspaceIdScheduleIdDeliverUrl(
      workspaceId,
      scheduleId,
    ),
    window.location.origin,
  );
  async function change(action: ScheduleWebhookChange["action"]) {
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
            : action === "activate"
              ? { version, action, approval: approval! }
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
      <p
        role="status"
        key={String(active)}
        className="motion-safe:animate-in motion-safe:fade-in"
      >
        {!scheduleActive
          ? "The Schedule is inactive. Concord skips deliveries."
          : active
            ? "Delivery is active. Send signed events to:"
            : "Delivery is off. Send a signed sample to preview the agent input without starting a Run."}
      </p>
      {active && (
        <>
          <code className="select-all">{delivery.href}</code>
          <Button
            className="self-start"
            size="sm"
            disabled={pending}
            onClick={() => change("pause")}
          >
            Pause delivery
          </Button>
        </>
      )}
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
          {active ? (
            <p>Event fields: {fields.join(", ") || "None"}</p>
          ) : (
            <>
              <Field>
                <FieldLabel htmlFor="webhook-fields">Event fields</FieldLabel>
                <Input
                  id="webhook-fields"
                  placeholder="event, title"
                  value={text}
                  disabled={pending}
                  onChange={(event) =>
                    setDraft({
                      version: draft?.version ?? version,
                      text: event.target.value,
                    })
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
            </>
          )}
          <details>
            <summary className="cursor-pointer font-medium">
              {active ? "How to sign events" : "How to send a signed sample"}
            </summary>
            <div className="mt-2 grid gap-2">
              <p>POST a JSON object with up to 32 fields and 64 KiB.</p>
              {!active && <code className="select-all">{endpoint.href}</code>}
              <p>
                Set X-Concord-Timestamp to Unix seconds within five minutes of
                now. Set X-Concord-Delivery to a unique ID of up to 128 letters,
                digits, underscores or hyphens.
              </p>
              <p>
                Set X-Concord-Signature to the lowercase hex HMAC-SHA256 of{" "}
                <code>
                  {active ? "deliver" : "preview"}.timestamp.deliveryID.rawBody
                </code>
                . Use the signing key as text and include all three periods.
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
              <p>Disabled tools: {disabledTools.join(", ") || "None"}</p>
              {!active && (
                <>
                  <p>
                    Approve these fields and tool restrictions. Concord skips
                    events while delivery is paused or another Run is active.
                  </p>
                  <Button
                    className="justify-self-start"
                    size="sm"
                    disabled={
                      pending || !!draft || !approval || !scheduleActive
                    }
                    onClick={() => change("activate")}
                  >
                    Approve and activate
                  </Button>
                </>
              )}
            </div>
          ) : (
            <p role="status">Waiting for a signed sample.</p>
          )}
        </>
      )}
      {receipts.length > 0 && (
        <div>
          <p className="font-medium">Recent deliveries</p>
          <ul className="mt-1 max-h-60 divide-y overflow-y-auto">
            {receipts.map(
              ({ deliveryId, runId, outcome, reason, receivedAt }) => (
                <li key={deliveryId ?? receivedAt} className="grid gap-1 py-2">
                  <div className="flex flex-wrap justify-between gap-1">
                    <span className="font-medium">
                      {
                        {
                          accepted: "Accepted",
                          skipped: "Skipped",
                          rejected: "Rejected",
                        }[outcome]
                      }
                    </span>
                    <time
                      className="text-muted-foreground"
                      dateTime={receivedAt}
                    >
                      {new Date(receivedAt).toLocaleString()}
                    </time>
                  </div>
                  {deliveryId && <code>{deliveryId}</code>}
                  {runId && <code>Run {runId}</code>}
                  {reason && <span>{reason}</span>}
                </li>
              ),
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
