import type { PostApiWorkspacesWorkspaceIdStoriesDeliveryBodyPlacementSide } from "@/api/generated/models";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useRef } from "react";
import {
  storyDeliverySchema,
  type ArtifactCollection,
} from "@werkli/contracts";
import { storyTitle } from "@/story-order";
import type { ApiError } from "@/lib/api-client";
import * as werkli from "@/api/generated/werkli";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { deliveryLabels } from "./story-board";

type Status = keyof typeof deliveryLabels;
type Story = ArtifactCollection["artifacts"][number];
type Receipt = NonNullable<NonNullable<Story["priority"]>["reviewedPlacement"]>;
export type DeliveryNotices = Map<
  string,
  { expires: number; accepted?: (receipt: Receipt) => void }
>;
export type DeliveryUndoConfirmation = {
  workspaceId: string;
  description: string;
  retry: boolean;
  confirm: () => void;
};
export const DeliveryUndoContext = createContext<{
  notices: DeliveryNotices;
  canUndo: (workspaceId: string) => boolean;
  prompt: (request: DeliveryUndoConfirmation) => void;
} | null>(null);

type DeliveryChange =
  werkli.PostApiWorkspacesWorkspaceIdStoriesDeliveryMutationVariables;

export function useDeliveryUndo(workspaceId: string) {
  const context = useContext(DeliveryUndoContext);
  if (!context) throw new Error("Missing delivery Undo provider");
  return {
    waitForPlacement: (
      version: string,
      accepted: (receipt: Receipt) => void,
    ) => {
      if (!context.notices.has(version))
        context.notices.set(version, { expires: Date.now() + 60000, accepted });
    },
    observe: (
      id: string,
      receipt: Receipt,
      offer?: (receipt: Receipt) => void,
    ) => {
      const now = Date.now();
      const expires = Date.parse(receipt.until);
      if (expires <= now) return;
      for (const [key, value] of context.notices)
        if (value.expires <= now) context.notices.delete(key);
      const pending = context.notices.get(receipt.version);
      if (pending && !pending.accepted) return;
      const accepted = pending?.accepted ?? offer;
      if (receipt.applied && !accepted) return;
      context.notices.set(receipt.version, { expires });
      if (receipt.applied) accepted?.(receipt);
      else positionFailed(id);
    },
    canUndo: () => context.canUndo(workspaceId),
    prompt: (
      error: ApiError,
      variables: DeliveryChange,
      description: string,
      submit: (change: DeliveryChange) => void,
    ) => {
      const retry = error.status === 503;
      if (
        !retry &&
        (error.code !== "open_work" || variables.data.confirmOpenWork)
      )
        return false;
      if (context.canUndo(variables.workspaceId))
        context.prompt({
          workspaceId: variables.workspaceId,
          retry,
          description: retry
            ? error.message
            : `${description} may still have open work.`,
          confirm: () =>
            submit(
              retry
                ? variables
                : {
                    ...variables,
                    data: { ...variables.data, confirmOpenWork: true },
                  },
            ),
        });
      return true;
    },
  };
}
function positionFailed(id: string) {
  toast({
    id,
    type: "error",
    title: "Card position changed",
    description:
      "The status changed, but another move prevented the selected position. Check the order and move the card again.",
  });
}
export type Destination = {
  anchor: Story;
  side: PostApiWorkspacesWorkspaceIdStoriesDeliveryBodyPlacementSide;
};

export function boardTransition(from: Status, to: Status) {
  return {
    action: from === "done" && to === "in-progress" ? ("reopen" as const) : to,
    ...(to === "in-progress" && { assignIfUnassigned: true }),
  };
}

export function useDeliveryCache(workspaceId: string) {
  const client = useQueryClient();
  function invalidate(path: string) {
    void client.invalidateQueries({
      queryKey:
        werkli.getGetApiWorkspacesWorkspaceIdArtifactsQueryKey(workspaceId),
    });
    void client.invalidateQueries({
      queryKey: werkli.getGetApiWorkspacesWorkspaceIdArtifactQueryKey(
        workspaceId,
        { path },
      ),
    });
  }
  function latestDelivery(path: string) {
    return client
      .fetchQuery({
        ...werkli.getGetApiWorkspacesWorkspaceIdArtifactQueryOptions(
          workspaceId,
          { path },
        ),
        staleTime: 0,
      })
      .catch(() => undefined);
  }
  return { invalidate, latestDelivery };
}

export function useBoardMoves(
  workspaceId: string,
  collection?: ArtifactCollection,
) {
  const { invalidate, latestDelivery } = useDeliveryCache(workspaceId);
  const undo = useDeliveryUndo(workspaceId);
  const pending = useRef(new Map<string, { version: string; undo: boolean }>());
  const revision =
    collection?.sourceStatus === "current" &&
    collection.indexStatus === "current"
      ? collection.indexedRevision
      : undefined;
  const move = werkli.usePostApiWorkspacesWorkspaceIdStoriesDelivery({
    mutation: {
      onSettled: (_, __, { data }) => invalidate(data.path),
      onSuccess: ({ revision, reviewUrl, placementVersion }, { data }) => {
        const id = `delivery-${workspaceId}-${data.path}`;
        const story = collection?.artifacts.find(
          (item) => item.path === data.path,
        );
        const description = story && storyTitle(story);
        if (reviewUrl) {
          toast({
            id,
            title:
              data.action === "undo"
                ? "Undo submitted for review"
                : "Move submitted for review",
            description,
          });
          if (!placementVersion) return;
        }
        if (placementVersion) {
          pending.current.set(id, {
            version: placementVersion,
            undo: data.action === "undo",
          });
          return;
        }
        if (data.action === "undo") {
          toast({ id, title: "Move undone" });
          return;
        }
        if (revision === data.baseRevision) return;
        const target = storyDeliverySchema.shape.status.parse(
          data.action === "reopen" ? "in-progress" : data.action,
        );
        offerUndo(
          id,
          data.path,
          target,
          revision,
          description,
          placementVersion,
        );
      },
      onError: async (error, variables) => {
        const { data } = variables;
        if (data.action === "undo") {
          const story = collection?.artifacts.find(
            (item) => item.path === data.path,
          );
          if (
            undo.prompt(
              error,
              variables,
              story ? storyTitle(story) : data.path,
              move.mutate,
            )
          )
            return;
          if (error.status !== 409) {
            toast.error(error.message);
            return;
          }
        } else if (
          error.code !== "delivery_conflict" &&
          error.code !== "stale_base"
        )
          return;
        const latest = await latestDelivery(data.path);
        toast({
          type: "error",
          title: "Move declined",
          description:
            latest?.delivery &&
            latest.indexStatus === "current" &&
            latest.sourceStatus === "current"
              ? `${deliveryLabels[latest.delivery.status]}. Last change by ${latest.deliveryHistory?.[0]?.actor ?? "Git"}.`
              : "Refresh the Story to check its current column.",
        });
      },
    },
  });
  function offerUndo(
    id: string,
    path: string,
    target: Status,
    baseRevision: string,
    description: string | undefined,
    placementVersion: string | undefined,
    deadline?: string,
  ) {
    toast({
      id,
      title: `Moved to ${deliveryLabels[target]}`,
      description,
      duration: deadline
        ? Math.min(12000, Math.max(1, Date.parse(deadline) - Date.now()))
        : 12000,
      action: {
        label: "Undo",
        onAction: () => {
          toast.dismiss(id);
          if (deadline && Date.now() >= Date.parse(deadline)) return;
          if (!undo.canUndo()) return;
          move.mutate({
            workspaceId,
            data: {
              path,
              baseRevision,
              action: "undo",
              ...(placementVersion && {
                placement: { version: placementVersion },
              }),
            },
          });
        },
      },
    });
  }
  useEffect(() => {
    if (!revision) return;
    for (const story of collection?.artifacts ?? []) {
      const id = `delivery-${workspaceId}-${story.path}`;
      const submitted = pending.current.get(id);
      const reviewed = story.priority?.reviewedPlacement;
      if (submitted && submitted.version === story.priority?.version) {
        pending.current.delete(id);
        if (submitted.undo) {
          toast({ id, title: "Move undone" });
          continue;
        }
      }
      if (submitted && submitted.version === story.priority?.failedPlacement) {
        pending.current.delete(id);
        if (!reviewed) positionFailed(id);
      }
      if (!reviewed) continue;
      if (!reviewed.applied) {
        undo.observe(id, reviewed);
      } else if (
        reviewed.version === story.priority?.version &&
        story.delivery &&
        !story.delivery.pending
      ) {
        const status = story.delivery.status;
        undo.observe(id, reviewed, () =>
          offerUndo(
            id,
            story.path,
            status,
            reviewed.revision,
            storyTitle(story),
            reviewed.version,
            reviewed.until,
          ),
        );
      }
    }
  }, [collection, revision, workspaceId, undo]);
  const warning = move.error?.code === "open_work";
  const retry = move.error?.status === 503;
  return {
    submit:
      revision && !move.isPending
        ? (story: Story, to: Status, destination?: Destination) => {
            if (!story.delivery || story.delivery.status === to) return;
            move.mutate({
              workspaceId,
              data: {
                path: story.path,
                baseRevision: revision,
                ...boardTransition(story.delivery.status, to),
                ...(story.priority && {
                  placement: {
                    version: story.priority.version,
                    ...(destination?.anchor.priority &&
                      destination.anchor.id && {
                        side: destination.side,
                        anchor: destination.anchor.id,
                        anchorVersion: destination.anchor.priority.version,
                      }),
                  },
                }),
              },
            });
          }
        : undefined,
    feedback: move.error &&
      move.variables?.data.action !== "undo" &&
      move.error.code !== "delivery_conflict" &&
      move.error.code !== "stale_base" && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) move.reset();
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {warning ? "Mark this Story as Done?" : "Could not move Story"}
              </DialogTitle>
              <DialogDescription>{move.error.message}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => move.reset()}>
                {move.error.code === "move_conflict" ? "Dismiss" : "Cancel"}
              </Button>
              {(warning || retry) && (
                <Button
                  onClick={() =>
                    move.mutate({
                      workspaceId: move.variables!.workspaceId,
                      data: {
                        ...move.variables!.data,
                        ...(warning && { confirmOpenWork: true }),
                      },
                    })
                  }
                >
                  {warning ? "Mark Done anyway" : "Retry"}
                </Button>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ),
  };
}
