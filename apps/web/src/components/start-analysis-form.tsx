import * as concord from "@/api/generated/concord";
import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Capability } from "@concord/contracts";
import {
  RichCombobox,
  type RichComboboxOption,
} from "@/components/rich-combobox";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { RequestErrorAlert, useWorkspace } from "@/lib/page-primitives";

function deriveTaskReference(instruction: string): string {
  const slug = instruction
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug ? `task-${slug}` : `task-${crypto.randomUUID().slice(0, 8)}`;
}

export function StartAnalysisForm({
  workspaceId,
  idPrefix,
  enabled = true,
  compact = false,
  onCreated,
  renderActions,
}: {
  workspaceId: string;
  idPrefix: string;
  enabled?: boolean;
  compact?: boolean;
  onCreated: (sessionId: string, sessionNumber: number) => void;
  renderActions?: (submitButton: ReactNode) => ReactNode;
}) {
  const client = useQueryClient();
  const { data: workspace } = useWorkspace(workspaceId);
  const [originKind, setOriginKind] = useState<"task" | "artifact">("task");
  const [originReference, setOriginReference] = useState("");
  const [selectedArtifactId, setSelectedArtifactId] = useState("");
  const [agentProfileId, setAgentProfileId] = useState("");
  const [instruction, setInstruction] = useState("");
  const [referenceError, setReferenceError] = useState<string | null>(null);
  const [excludedCapabilities, setExcludedCapabilities] = useState<
    Capability[]
  >([]);

  const optionalCapabilities =
    workspace?.capabilities.filter((c) => c !== "core") ?? [];
  const selectedCapabilities = optionalCapabilities.filter(
    (c) => !excludedCapabilities.includes(c),
  );

  const agentProfiles = concord.useGetApiWorkspacesWorkspaceIdAgents(
    workspaceId,
    {
      query: { enabled },
    },
  );
  const artifactsQuery = concord.useGetApiWorkspacesWorkspaceIdArtifacts(
    workspaceId,
    undefined,
    {
      query: { enabled: enabled && originKind === "artifact", retry: false },
    },
  );

  const enabledAgents = (agentProfiles.data ?? []).filter((a) => a.enabled);
  const artifactOptions: RichComboboxOption[] = (
    artifactsQuery.data?.artifacts ?? []
  )
    .filter((artifact): artifact is typeof artifact & { id: string } =>
      Boolean(artifact.id),
    )
    .map((artifact) => ({
      value: artifact.id,
      label: artifact.title ?? artifact.id,
      badge: artifact.type ?? undefined,
      subtitle: artifact.id,
      keywords: [artifact.id, artifact.title, artifact.path, artifact.type]
        .filter(Boolean)
        .join(" "),
    }));

  const sessionsKey =
    concord.getGetApiWorkspacesWorkspaceIdAnalysisSessionsQueryKey(workspaceId);
  const start = concord.usePostApiWorkspacesWorkspaceIdAnalysisSessions({
    mutation: {
      onSuccess: async ({ session }) => {
        await client.invalidateQueries({ queryKey: sessionsKey });
        setOriginKind("task");
        setOriginReference("");
        setSelectedArtifactId("");
        setInstruction("");
        setReferenceError(null);
        setExcludedCapabilities([]);
        onCreated(session.id, session.number);
      },
    },
  });

  const canSubmit = Boolean(instruction.trim());

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const trimmedInstruction = instruction.trim();
        if (!trimmedInstruction) return;
        if (originKind === "artifact" && !selectedArtifactId) {
          setReferenceError("Choose an indexed artifact to analyze.");
          return;
        }
        setReferenceError(null);
        const origin =
          originKind === "artifact"
            ? ({ kind: "artifact", artifactId: selectedArtifactId } as const)
            : ({
                kind: "task",
                taskId:
                  originReference.trim() ||
                  deriveTaskReference(trimmedInstruction),
              } as const);
        start.mutate({
          workspaceId,
          data: {
            origin,
            instruction: trimmedInstruction,
            capabilities: ["core", ...selectedCapabilities],
            ...(agentProfileId ? { agentProfileId } : {}),
          },
        });
      }}
    >
      <FieldGroup>
        <FieldGroup
          className={
            compact
              ? "grid grid-cols-1 gap-3 sm:grid-cols-[150px_minmax(0,1fr)]"
              : "grid grid-cols-1 gap-4 md:grid-cols-[180px_minmax(0,1fr)]"
          }
        >
          <Field>
            <FieldLabel htmlFor={`${idPrefix}-origin-kind`}>
              Origin type
            </FieldLabel>
            <NativeSelect
              id={`${idPrefix}-origin-kind`}
              value={originKind}
              onChange={(event) => {
                setOriginKind(event.target.value as "task" | "artifact");
                setReferenceError(null);
              }}
            >
              <NativeSelectOption value="task">Task</NativeSelectOption>
              <NativeSelectOption value="artifact">Artifact</NativeSelectOption>
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor={`${idPrefix}-origin-reference`}>
              {originKind === "task" ? "Task reference (optional)" : "Artifact"}
            </FieldLabel>
            {originKind === "task" ? (
              <Input
                id={`${idPrefix}-origin-reference`}
                name="originReference"
                value={originReference}
                onChange={(e) => setOriginReference(e.target.value)}
                placeholder="Optional — e.g. task-13 or JIRA-42"
                maxLength={255}
              />
            ) : (
              <RichCombobox
                id={`${idPrefix}-origin-reference`}
                value={selectedArtifactId}
                onValueChange={(value) => {
                  setSelectedArtifactId(value);
                  setReferenceError(null);
                }}
                options={artifactOptions}
                compact
                popupLabel="Choose an artifact"
                searchLabel="Search artifacts"
                listLabel="Workspace artifacts"
                placeholder={
                  artifactsQuery.isPending
                    ? "Loading artifacts…"
                    : "Choose an indexed artifact…"
                }
                searchPlaceholder="Search by title, ID, or path…"
                emptyText="No indexed artifacts found."
                aria-invalid={Boolean(referenceError)}
                className="w-full"
              />
            )}
            {referenceError ? (
              <p role="alert" className="text-xs text-destructive">
                {referenceError}
              </p>
            ) : null}
          </Field>
        </FieldGroup>

        <Field>
          <FieldLabel htmlFor={`${idPrefix}-agent-profile`}>
            Agent profile
          </FieldLabel>
          <RichCombobox
            id={`${idPrefix}-agent-profile`}
            value={agentProfileId}
            onValueChange={setAgentProfileId}
            options={[
              {
                value: "",
                label: "Deterministic demo analyst",
                badge: "Built-in",
              },
              ...enabledAgents.map((agent): RichComboboxOption => ({
                value: agent.id,
                label: agent.name,
                badge:
                  agent.scope === "workspace_bot"
                    ? "Workspace bot"
                    : "Personal",
                subtitle: `${agent.provider}/${agent.model}`,
                keywords: [agent.provider, agent.model, agent.scope]
                  .filter(Boolean)
                  .join(" "),
              })),
            ]}
            popupLabel="Choose an agent profile"
            searchLabel="Search agent profiles"
            listLabel="Agent profiles"
            placeholder="Deterministic demo analyst (built-in)"
            searchPlaceholder="Search by name, scope, or model…"
            emptyText="No matching agent profiles."
            className="w-full"
          />
        </Field>

        <Field>
          <FieldLabel htmlFor={`${idPrefix}-instruction`}>
            Instruction
          </FieldLabel>
          <Textarea
            id={`${idPrefix}-instruction`}
            name="instruction"
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            rows={compact ? 4 : 6}
            className={compact ? "min-h-24" : "min-h-32"}
            placeholder="Describe what to investigate or validate against the pinned sources"
            required
            maxLength={20_000}
          />
        </Field>

        <FieldSet className={compact ? "border p-3" : "border p-4"}>
          <FieldLegend>Enabled capabilities</FieldLegend>
          <FieldGroup
            className={
              compact
                ? "grid grid-cols-2 gap-2.5 sm:grid-cols-4"
                : "grid grid-cols-2 gap-3 sm:grid-cols-4"
            }
          >
            <Field orientation="horizontal" data-disabled>
              <Checkbox id={`${idPrefix}-capability-core`} checked disabled />
              <FieldLabel htmlFor={`${idPrefix}-capability-core`}>
                Core
              </FieldLabel>
            </Field>
            {optionalCapabilities.map((capability) => (
              <Field orientation="horizontal" key={capability}>
                <Checkbox
                  id={`${idPrefix}-capability-${capability}`}
                  checked={selectedCapabilities.includes(capability)}
                  onCheckedChange={(checked) =>
                    setExcludedCapabilities((current) =>
                      checked
                        ? current.filter((item) => item !== capability)
                        : [...current, capability],
                    )
                  }
                />
                <FieldLabel
                  className="capitalize"
                  htmlFor={`${idPrefix}-capability-${capability}`}
                >
                  {capability}
                </FieldLabel>
              </Field>
            ))}
          </FieldGroup>
        </FieldSet>

        {start.isError ? <RequestErrorAlert error={start.error} /> : null}

        {(() => {
          const submitButton = (
            <Button
              className={renderActions ? undefined : "w-fit"}
              type="submit"
              disabled={start.isPending || !canSubmit}
            >
              {start.isPending ? <Spinner data-icon="inline-start" /> : null}
              {start.isPending ? "Starting..." : "Start analysis"}
            </Button>
          );
          return renderActions ? renderActions(submitButton) : submitButton;
        })()}
      </FieldGroup>
    </form>
  );
}
