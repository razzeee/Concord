import { useRef, type DragEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ArtifactCollection } from "@werkli/contracts";
import * as werkli from "@/api/generated/werkli";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";

type Story = ArtifactCollection["artifacts"][number];
type Side = "before" | "after";

export function useStoryPriority(workspaceId: string, editable: boolean) {
  const client = useQueryClient();
  const source = useRef<Story | null>(null);
  const change = werkli.usePostApiWorkspacesWorkspaceIdStoriesPriority({
    mutation: {
      onSettled: (_, __, variables) =>
        client.invalidateQueries({
          queryKey: werkli.getGetApiWorkspacesWorkspaceIdArtifactsQueryKey(
            variables.workspaceId,
          ),
        }),
      onSuccess: ({ version }, { workspaceId, data }) => {
        if (data.side === "undo") {
          toast.success("Priority restored");
          return;
        }
        const notice = toast({
          id: `priority-${workspaceId}`,
          title: "Priority updated",
          duration: 12000,
          action: {
            label: "Undo",
            onAction: () => {
              toast.dismiss(notice);
              change.mutate({
                workspaceId,
                data: {
                  id: data.id,
                  status: data.status,
                  version,
                  side: "undo",
                },
              });
            },
          },
        });
      },
      onError: (error) => toast.error(error.message),
    },
  });
  function move(story: Story, anchor: Story, side: Side) {
    if (
      !editable ||
      !story.id ||
      !story.priority ||
      !story.delivery ||
      !anchor.id ||
      change.isPending
    )
      return;
    change.mutate({
      workspaceId,
      data: {
        id: story.id,
        status: story.delivery.status,
        version: story.priority.version,
        anchor: anchor.id,
        side,
      },
    });
  }
  function menu(story: Story, previous?: Story, next?: Story) {
    if (!editable || !story.priority) return null;
    return (
      <>
        {previous && (
          <DropdownMenuItem
            disabled={change.isPending}
            onSelect={() => move(story, previous, "before")}
          >
            Move up
          </DropdownMenuItem>
        )}
        {next && (
          <DropdownMenuItem
            disabled={change.isPending}
            onSelect={() => move(story, next, "after")}
          >
            Move down
          </DropdownMenuItem>
        )}
      </>
    );
  }
  function drag(story: Story) {
    if (!editable || !story.priority || change.isPending) return;
    const side = (event: DragEvent<HTMLLIElement>) => {
      if (
        !source.current ||
        source.current.id === story.id ||
        source.current.delivery?.status !== story.delivery?.status
      )
        return;
      const bounds = event.currentTarget.getBoundingClientRect();
      return event.clientY < bounds.top + bounds.height / 2
        ? "before"
        : "after";
    };
    return {
      draggable: true,
      onDragStart(event: DragEvent<HTMLLIElement>) {
        source.current = story;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", story.path);
      },
      onDragEnd() {
        source.current = null;
      },
      onDragOver(event: DragEvent<HTMLLIElement>) {
        const target = side(event);
        if (!target) return;
        event.preventDefault();
        event.currentTarget.dataset.drop = target;
      },
      onDragLeave(event: DragEvent<HTMLLIElement>) {
        delete event.currentTarget.dataset.drop;
      },
      onDrop(event: DragEvent<HTMLLIElement>) {
        delete event.currentTarget.dataset.drop;
        const target = side(event);
        if (!target || !source.current) return;
        event.preventDefault();
        event.stopPropagation();
        move(source.current, story, target);
        source.current = null;
      },
    };
  }
  return { menu, drag };
}
