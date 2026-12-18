import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { UserCheckIcon } from "lucide-react";
import type { ImpersonationActor } from "@concord/contracts";
import * as concord from "@/api/generated/concord";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { saveImpersonationReturnPath } from "@/lib/impersonation";

export function ImpersonateUserDialog({
  user,
  onOpenChange,
}: {
  user: (Pick<ImpersonationActor, "id" | "name"> & { email?: string }) | null;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const startImpersonation = concord.usePostApiAdminUsersUserIdImpersonate({
    mutation: {
      onSuccess: () => {
        saveImpersonationReturnPath(
          `${window.location.pathname}${window.location.search}`,
        );
        queryClient.clear();
        window.location.assign("/");
      },
      onError: (err) => setError(err.message),
    },
  });

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen) {
      setReason("");
      setError(null);
      startImpersonation.reset();
    }
    onOpenChange(nextOpen);
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user) return;
    setError(null);
    const trimmed = reason.trim();
    startImpersonation.mutate({
      userId: user.id,
      data: trimmed ? { reason: trimmed } : {},
    });
  }

  return (
    <Dialog open={user !== null} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Impersonate user</DialogTitle>
          <DialogDescription>
            Sign in temporarily as{" "}
            <span className="font-medium text-foreground">{user?.name}</span>
            {user?.email ? ` (${user.email})` : ""}.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {error ? (
            <Alert variant="destructive">
              <AlertTitle>Could not start impersonation</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}

          <p className="text-xs leading-5 text-muted-foreground">
            This session lasts up to 1 hour and records your administrator
            account on every audited action. Sensitive account, credential, and
            admin actions are disabled while impersonating.
          </p>

          <Field>
            <FieldLabel htmlFor="impersonation-reason">
              Reason (optional)
            </FieldLabel>
            <Input
              id="impersonation-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="e.g. Debugging workspace permissions"
              maxLength={500}
              disabled={startImpersonation.isPending}
              autoFocus
            />
            <FieldDescription>
              Recorded in the audit log when impersonation begins.
            </FieldDescription>
          </Field>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={startImpersonation.isPending}
              onClick={() => handleOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={startImpersonation.isPending}>
              {startImpersonation.isPending ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <UserCheckIcon data-icon="inline-start" />
              )}
              {startImpersonation.isPending
                ? "Starting..."
                : "Start impersonating"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
