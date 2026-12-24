import { useState } from "react";
import * as werkli from "@/api/generated/werkli";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { RemoteWorkspaces } from "./remote-workspaces";

export function PersonalIdentity({ userId }: { userId: string }) {
  const [draft, setDraft] = useState("");
  const identity = werkli.useGetApiAccountFederation({
    query: {
      queryKey: [...werkli.getGetApiAccountFederationQueryKey(), userId],
      gcTime: 0,
      refetchInterval: 10000,
    },
  });
  const change = werkli.usePutApiAccountFederation({
    mutation: { onSettled: () => identity.refetch() },
  });
  const status = identity.data;
  if (identity.isError)
    return (
      <p role="alert">
        Could not load your personal identity.{" "}
        <Button
          variant="outline"
          size="sm"
          onClick={() => void identity.refetch()}
        >
          Retry
        </Button>
      </p>
    );
  if (!status) return <p role="status">Checking personal identity...</p>;
  if (!status.operatorEnabled && !status.handle) return null;
  const ready =
    status.operatorEnabled && status.originReady && status.proxyReady;
  const handle = status.handle ?? draft;
  function save(enabled: boolean, workspaceId?: string) {
    if (change.isPending || !status) return;
    change.mutate({
      data: {
        handle,
        enabled,
        previous: status.version,
        ...(workspaceId && { workspaceId }),
      },
    });
  }
  return (
    <>
      <Separator />
      <section
        aria-labelledby="personal-identity"
        className="flex min-w-0 flex-col gap-3 text-sm wrap-anywhere"
      >
        <h2 id="personal-identity" className="text-xl font-semibold">
          Personal identity
        </h2>
        {status.handle && (
          <p>
            This handle is permanent. Repository readers can see it in Git
            history.
          </p>
        )}
        {(ready || status.enabled) && (
          <p>
            With federation enabled, people on the Fediverse can find your
            display name and handle. They can link your replies across projects.
            Your workspace list stays private.
          </p>
        )}
        {!ready && <p>Federation is unavailable on this installation.</p>}
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            save(!status.enabled);
          }}
        >
          {!status.handle && (
            <Field className="basis-full">
              <FieldLabel htmlFor="personal-handle">Handle</FieldLabel>
              <Input
                id="personal-handle"
                value={draft}
                required
                pattern="[a-z0-9_]{1,30}"
                maxLength={30}
                autoCapitalize="none"
                disabled={!ready || change.isPending}
                onChange={(event) => {
                  if (change.isError) change.reset();
                  setDraft(event.target.value);
                }}
                aria-describedby="handle-help"
              />
              <p id="handle-help" className="text-xs text-muted-foreground">
                Use lowercase letters, numbers or underscores. You cannot change
                this handle later.
              </p>
            </Field>
          )}
          {handle && (
            <strong className="min-w-0 self-center">
              @{handle}@{status.domain}
            </strong>
          )}
          <Button
            type="submit"
            size="sm"
            variant={status.enabled ? "outline" : "default"}
            disabled={change.isPending || (!ready && !status.enabled)}
          >
            {status.enabled
              ? "Disable identity"
              : status.handle
                ? "Enable identity"
                : "Create personal identity"}
          </Button>
        </form>
        {status.enabled && (
          <FieldSet>
            <FieldLegend>Where to use this handle</FieldLegend>
            <p>
              You decide which replies to send in each workspace. Disabling your
              identity clears these choices. Other servers can keep earlier
              replies.
            </p>
            {status.workspaces.length === 0 && (
              <p className="text-muted-foreground">
                No workspaces are available.
              </p>
            )}
            {status.workspaces.map(({ id, name, allowed, available }) => (
              <div className="flex items-center gap-2" key={id}>
                <Checkbox
                  id={`consent-${id}`}
                  checked={allowed}
                  disabled={
                    change.isPending || (!allowed && (!ready || !available))
                  }
                  onCheckedChange={(checked) => save(Boolean(checked), id)}
                />
                <FieldLabel htmlFor={`consent-${id}`}>{name}</FieldLabel>
                {!available && (
                  <span className="text-muted-foreground">Unavailable</span>
                )}
              </div>
            ))}
          </FieldSet>
        )}
        <div role="status">
          {change.isPending ? (
            "Saving..."
          ) : change.isSuccess ? (
            <span
              key={status.version}
              className="motion-safe:animate-in motion-safe:fade-in"
            >
              Saved
            </span>
          ) : null}
        </div>
        {change.isError && (
          <p role="alert" className="text-destructive">
            {change.error.message}
          </p>
        )}
        {ready && status.handle && (
          <RemoteWorkspaces
            key={`${userId}-${status.enabled}`}
            enabled={status.enabled}
            userId={userId}
            handle={`@${handle}@${status.domain}`}
          />
        )}
      </section>
    </>
  );
}
