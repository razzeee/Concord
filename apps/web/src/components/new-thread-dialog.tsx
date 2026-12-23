import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { WorkbenchPermissionMode } from "@werkli/contracts";
import { PlayIcon } from "lucide-react";
import * as werkli from "@/api/generated/werkli";
import { useWorkspace } from "@/lib/page-primitives";
import { useCodingDelivery } from "@/lib/coding-delivery";
import { WorkbenchPermissionModePicker } from "@/components/workbench-permission-mode-picker";
import {
  useWorkbenchReadiness,
  WorkbenchRepositorySelect,
  WorkspaceSetupHint,
} from "@/components/workspace-readiness";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import {
  WorkspaceModelPicker,
  type SelectedModel,
} from "@/components/ai-elements";

export type ThreadStory = {
  coding?: boolean;
  storyArtifactId: string;
  storyPath: string;
  storyRevision: string;
  targetRepositoryId?: string | undefined;
};

export function threadStoryPin(
  story: {
    id: string | null;
    path: string;
    properties: Record<string, unknown>;
  },
  revision: string,
): ThreadStory | undefined {
  if (!story.id) return undefined;
  const target = story.properties?.target_repository_id;
  return {
    coding: true,
    storyArtifactId: story.id,
    storyPath: story.path,
    storyRevision: revision,
    targetRepositoryId: typeof target === "string" ? target : undefined,
  };
}

function NewThreadDialogForm({
  workspaceId,
  initialTitle,
  initialPrompt,
  story,
  onCancel,
  onCreated,
}: {
  workspaceId: string;
  initialTitle: string;
  initialPrompt: string;
  story?: ThreadStory | undefined;
  onCancel: () => void;
  onCreated: (thread: { id: string; number?: number }) => void;
}) {
  const client = useQueryClient();
  const delivery = useCodingDelivery(workspaceId);
  const { data: workspace } = useWorkspace(workspaceId);
  const [repositoryId, setRepositoryId] = useState(
    story?.targetRepositoryId ?? "",
  );
  const readiness = useWorkbenchReadiness(
    workspaceId,
    true,
    true,
    repositoryId,
  );
  const [title, setTitle] = useState(initialTitle);
  const description = readiness.application?.activeRepository
    ? readiness.application.activeRepository.description
    : readiness.application?.description;
  const [prompt, setPrompt] = useState(initialPrompt);
  const [model, setModel] = useState<SelectedModel | null>(null);
  const [permissionModeOverride, setPermissionModeOverride] =
    useState<WorkbenchPermissionMode | null>(null);
  const permissionMode: WorkbenchPermissionMode =
    permissionModeOverride ??
    workspace?.workbenchPermissionMode ??
    "supervised";

  const createThread = werkli.usePostApiWorkspacesWorkspaceIdWorkbenchThreads({
    mutation: {
      onSuccess: async (res) => {
        if (story?.coding) delivery.report(res);
        await client.invalidateQueries({
          queryKey:
            werkli.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsQueryKey(
              workspaceId,
            ),
        });
        onCreated({ id: res.id, number: res.number });
      },
    },
  });

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const trimmedPrompt = prompt.trim();
        if (!trimmedPrompt || readiness.missing || readiness.checking) return;
        const trimmedTitle = title.trim();
        createThread.mutate({
          workspaceId,
          data: {
            ...(trimmedTitle ? { title: trimmedTitle } : {}),
            prompt: trimmedPrompt,
            ...(story?.coding && { codingRequestId: delivery.codingRequestId }),
            ...(story && {
              storyArtifactId: story.storyArtifactId,
              storyPath: story.storyPath,
              storyRevision: story.storyRevision,
            }),
            ...(readiness.application && {
              repositoryId: readiness.application.id,
              sourceGeneration: readiness.application.sourceGeneration,
            }),
            ...(permissionModeOverride !== null
              ? { permissionMode: permissionModeOverride }
              : {}),
            ...(model
              ? {
                  agentProfileId: model.agentProfileId,
                  model: model.model,
                }
              : {}),
          },
        });
      }}
    >
      <FieldGroup>
        {(story ||
          readiness.applications.some(
            (repo) => repo.kind === "application",
          )) && (
          <Field>
            <FieldLabel htmlFor="workbench-repository">
              Application repository
            </FieldLabel>
            <WorkbenchRepositorySelect
              id="workbench-repository"
              readiness={readiness}
              storyTarget={story?.targetRepositoryId}
              onChange={setRepositoryId}
            />
            {description && (
              <p className="text-sm text-muted-foreground">{description}</p>
            )}
          </Field>
        )}
        <Field>
          <FieldLabel htmlFor="workbench-new-thread-title">
            Title (optional)
          </FieldLabel>
          <Input
            id="workbench-new-thread-title"
            placeholder="Defaults to the first line of your prompt"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={120}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="workbench-new-thread-prompt">Prompt</FieldLabel>
          <Textarea
            id="workbench-new-thread-prompt"
            placeholder="Describe what you want the agent to build, fix, or investigate..."
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={5}
            className="min-h-28"
            required
            maxLength={20_000}
          />
        </Field>
        <div className="flex flex-wrap items-start gap-4">
          {readiness.hasModels ? (
            <Field className="w-auto">
              <FieldLabel>Model</FieldLabel>
              <div>
                <WorkspaceModelPicker
                  workspaceId={workspaceId}
                  value={model}
                  onChange={setModel}
                  disabled={createThread.isPending}
                />
              </div>
            </Field>
          ) : null}
          <Field className="w-auto">
            <FieldLabel>Permissions</FieldLabel>
            <div>
              <WorkbenchPermissionModePicker
                value={permissionMode}
                onChange={setPermissionModeOverride}
                disabled={createThread.isPending}
              />
            </div>
          </Field>
        </div>
        {readiness.missing ? (
          <WorkspaceSetupHint
            workspaceId={workspaceId}
            missing={readiness.missing}
            onRetry={readiness.retry}
            preserveTask
          />
        ) : null}
        {createThread.isError ? (
          <Alert variant="destructive">
            <AlertDescription>{createThread.error.message}</AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter className="mt-2">
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={
              createThread.isPending ||
              !prompt.trim() ||
              readiness.checking ||
              Boolean(readiness.missing)
            }
          >
            {createThread.isPending ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <PlayIcon data-icon="inline-start" />
            )}
            {createThread.isPending ? "Starting..." : "Start thread"}
          </Button>
        </DialogFooter>
      </FieldGroup>
    </form>
  );
}

export function NewThreadDialog({
  workspaceId,
  open,
  onOpenChange,
  onCreated,
  initialTitle = "",
  initialPrompt = "",
  story,
}: {
  workspaceId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (thread: { id: string; number?: number }) => void;
  initialTitle?: string;
  initialPrompt?: string;
  story?: ThreadStory | undefined;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New coding thread</DialogTitle>
          <DialogDescription>
            Start an interactive coding thread in an isolated Git worktree.
          </DialogDescription>
        </DialogHeader>
        {open ? (
          <NewThreadDialogForm
            key={`${initialTitle}\0${initialPrompt}`}
            workspaceId={workspaceId}
            initialTitle={initialTitle}
            initialPrompt={initialPrompt}
            story={story}
            onCancel={() => onOpenChange(false)}
            onCreated={(thread) => {
              onOpenChange(false);
              onCreated(thread);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
