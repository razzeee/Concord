import { useState } from "react";
import { usePostApiAccountFederationWithdraw } from "@/api/generated/werkli";
import type {
  GetApiDiscussionsStoryId200WithdrawalsItem,
  PostApiAccountFederationWithdrawBody,
} from "@/api/generated/models";
import { Button } from "@/components/ui/button";

const outcomes = {
  local: "No remote recipients.",
  pending: "Removal pending.",
  failed: "Removal failed.",
  sent: "Removal request accepted.",
};

export function ReplyWithdrawal({
  id,
  source,
  status,
  refresh,
}: Pick<PostApiAccountFederationWithdrawBody, "id" | "source"> & {
  status?: GetApiDiscussionsStoryId200WithdrawalsItem["status"];
  refresh: () => Promise<unknown>;
}) {
  const [confirming, setConfirming] = useState(false);
  const withdraw = usePostApiAccountFederationWithdraw({
    mutation: {
      gcTime: 0,
      onSettled: async () => {
        await refresh();
      },
    },
  });
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {status ? (
        <p
          role="status"
          key={status}
          className="motion-safe:animate-in motion-safe:fade-in"
        >
          Reply withdrawn here. <span>{outcomes[status]}</span>
        </p>
      ) : confirming ? (
        <p className="basis-full motion-safe:animate-in motion-safe:fade-in">
          You cannot undo this. Other servers may keep copies that identify you.
        </p>
      ) : (
        <Button size="sm" variant="outline" onClick={() => setConfirming(true)}>
          Withdraw reply
        </Button>
      )}
      {(status === "failed" || (!status && confirming)) && (
        <Button
          variant={status ? "outline" : "destructive"}
          size="sm"
          disabled={withdraw.isPending}
          onClick={() =>
            withdraw.mutate({
              data: { id, source, ...(status ? { retry: true as const } : {}) },
            })
          }
        >
          {withdraw.isPending
            ? "Requesting removal..."
            : status
              ? "Retry removal"
              : "Confirm withdrawal"}
        </Button>
      )}
      {!status && confirming && (
        <Button
          size="sm"
          variant="outline"
          disabled={withdraw.isPending}
          onClick={() => {
            withdraw.reset();
            setConfirming(false);
          }}
        >
          Cancel
        </Button>
      )}
      {withdraw.error && (
        <p role="alert">Could not request removal. Try again.</p>
      )}
    </div>
  );
}
