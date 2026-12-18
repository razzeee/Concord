import * as concord from "@/api/generated/concord";
import { useMemo, useState } from "react";
import {
  artifactRelationshipTypeSchema,
  idSchema,
  sharedDisplayNameSchema,
  type ArtifactCollection,
  type ArtifactRelationshipType,
} from "@concord/contracts";
import { PlusIcon, UserIcon, XIcon } from "lucide-react";
import {
  RichCombobox,
  RichOptionContent,
  type RichComboboxOption,
} from "@/components/rich-combobox";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { sessionOptions } from "@/lib/page-primitives";

const relationshipTypes = artifactRelationshipTypeSchema.options;

export function useWorkspaceMembersDirectory(workspaceId: string) {
  const session = concord.useGetApiSession(sessionOptions);
  const membersQuery = concord.useGetApiWorkspacesWorkspaceIdMemberIdentities(
    workspaceId,
    {
      query: {
        retry: false,
        refetchInterval: 15_000,
        staleTime: 15_000,
      },
    },
  );

  return useMemo(() => {
    const byId = new Map(
      (membersQuery.data ?? []).map((member) => [member.id, member]),
    );
    const me = session.data?.user;
    if (me && !byId.has(me.id))
      byId.set(me.id, {
        id: me.id,
        name: sharedDisplayNameSchema.parse(me.name),
      });
    const list = [...byId.values()].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    const resolveOwner = (owner: string) => {
      const email = owner.includes("@");
      const ref =
        me && owner.toLowerCase() === me.email.toLowerCase() ? me.id : owner;
      const id = idSchema.safeParse(ref).success ? ref : undefined;
      const label =
        byId.get(ref.toLowerCase())?.name ??
        (id || email || ref.startsWith("legacy-owner:")
          ? "Workspace member"
          : ref);
      return { id, label, ref, filter: !email || id ? ref : undefined };
    };
    return {
      list,
      resolveOwner,
      ownerLabel: (owner: string) => resolveOwner(owner).label,
      currentUserId: me?.id ?? "",
      currentUserEmail: me?.email ?? "",
    };
  }, [membersQuery.data, session.data?.user]);
}

export function OwnerChips({
  workspaceId,
  owners,
  onSelectOwner,
}: {
  workspaceId: string;
  owners: string[];
  onSelectOwner?: (owner: string) => void;
}) {
  const { resolveOwner } = useWorkspaceMembersDirectory(workspaceId);
  if (!owners.length) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {owners.map((owner) => {
        const { label, filter } = resolveOwner(owner);
        return onSelectOwner && filter ? (
          <button
            key={owner}
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onSelectOwner(filter);
            }}
            className="inline-flex items-center gap-1 rounded-full border bg-muted/40 px-2 py-0.5 text-2xs font-medium text-foreground transition-colors hover:bg-muted"
          >
            <UserIcon className="size-2.5 text-muted-foreground" />
            <span>{label}</span>
          </button>
        ) : (
          <Badge
            key={owner}
            variant="outline"
            className="gap-1 font-normal text-2xs"
          >
            <UserIcon className="size-2.5 text-muted-foreground" />
            {label}
          </Badge>
        );
      })}
    </span>
  );
}

export function OwnerPicker({
  workspaceId,
  value,
  onChange,
  id = "draft-owners",
}: {
  workspaceId: string;
  value: string[];
  onChange: (owners: string[]) => void;
  id?: string;
}) {
  const { list, resolveOwner, ownerLabel } =
    useWorkspaceMembersDirectory(workspaceId);
  const [customOwner, setCustomOwner] = useState("");
  const ownerKey = (owner: string) => resolveOwner(owner).ref.toLowerCase();
  const normalizedSelected = new Set(value.map(ownerKey));

  const toggle = (owner: string) => {
    const key = ownerKey(owner);
    if (normalizedSelected.has(key)) {
      onChange(value.filter((item) => ownerKey(item) !== key));
    } else {
      onChange([...value, owner]);
    }
  };

  const addCustom = () => {
    const trimmed = customOwner.trim();
    if (!trimmed) return;
    if (!normalizedSelected.has(ownerKey(trimmed))) {
      onChange([...value, trimmed]);
    }
    setCustomOwner("");
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-1.5">
        {list.map((member) => {
          const active = normalizedSelected.has(member.id);
          return (
            <button
              key={member.id}
              type="button"
              onClick={() => toggle(member.id)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors ${
                active
                  ? "border-primary bg-primary/10 font-medium text-foreground"
                  : "border-border bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground"
              }`}
            >
              <UserIcon className="size-3" />
              <span>{member.name}</span>
            </button>
          );
        })}
        {value
          .filter(
            (owner) => !list.some((member) => member.id === ownerKey(owner)),
          )
          .map((owner) => (
            <Badge key={owner} variant="secondary" className="gap-1">
              <span>{ownerLabel(owner)}</span>
              <button
                type="button"
                aria-label={`Remove ${ownerLabel(owner)}`}
                onClick={() => toggle(owner)}
                className="ml-0.5 rounded hover:text-destructive"
              >
                <XIcon className="size-3" />
              </button>
            </Badge>
          ))}
      </div>
      <div className="flex gap-2">
        <Input
          id={id}
          value={customOwner}
          onChange={(e) => setCustomOwner(e.target.value)}
          placeholder="Add another owner (optional)"
          className="h-8 text-xs"
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addCustom();
            }
          }}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!customOwner.trim()}
          onClick={addCustom}
        >
          Add
        </Button>
      </div>
    </div>
  );
}

type RelationshipDocument = ArtifactCollection["artifacts"][number];

function documentToRichOption(
  document: RelationshipDocument,
): RichComboboxOption {
  const title = document.title || document.path || document.id || "";
  const typeLabel = document.type?.replaceAll("-", " ") ?? "document";
  return {
    value: document.artifactId,
    label: title,
    badge: typeLabel,
    subtitle:
      document.path && document.path !== title ? document.path : undefined,
    keywords: [document.id, document.type, document.path]
      .filter(Boolean)
      .join(" "),
  };
}

export function featureToRichOption(
  item: Pick<RelationshipDocument, "id" | "title" | "path">,
): RichComboboxOption {
  return {
    value: item.id!,
    label: item.title ?? item.id!,
    badge: "feature",
    subtitle: item.path,
    keywords: [item.id, item.path].filter(Boolean).join(" "),
  };
}

export function RelationshipPicker({
  workspaceId,
  value,
  onChange,
}: {
  workspaceId: string;
  value: Array<{ type: ArtifactRelationshipType; target: string }>;
  onChange: (
    next: Array<{ type: ArtifactRelationshipType; target: string }>,
  ) => void;
}) {
  const artifactsQuery = concord.useGetApiWorkspacesWorkspaceIdArtifacts(
    workspaceId,
    undefined,
    {
      query: {
        staleTime: 60_000,
      },
    },
  );
  const [relType, setRelType] = useState<ArtifactRelationshipType>("part-of");
  const [selectedDocumentId, setSelectedDocumentId] = useState<string | null>(
    null,
  );
  const [customTarget, setCustomTarget] = useState("");

  const availableArtifacts = useMemo(
    () =>
      (artifactsQuery.data?.artifacts ?? []).filter(
        (artifact) => artifact.id || artifact.path,
      ),
    [artifactsQuery.data],
  );
  const documentOptions = useMemo(
    () => availableArtifacts.map(documentToRichOption),
    [availableArtifacts],
  );
  const selectedDocument =
    availableArtifacts.find(
      (artifact) => artifact.artifactId === selectedDocumentId,
    ) ?? null;
  const target =
    availableArtifacts.length > 0
      ? (selectedDocument?.id ?? selectedDocument?.path ?? "").trim()
      : customTarget.trim();

  const addRelationship = () => {
    if (!target) return;
    if (!value.some((r) => r.type === relType && r.target === target)) {
      onChange([...value, { type: relType, target }]);
    }
    setSelectedDocumentId(null);
    setCustomTarget("");
  };

  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect
          aria-label="Relationship type"
          value={relType}
          onChange={(e) =>
            setRelType(e.target.value as ArtifactRelationshipType)
          }
          className="w-40"
        >
          {relationshipTypes.map((type) => (
            <NativeSelectOption key={type} value={type}>
              {type}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {availableArtifacts.length > 0 ? (
          <RichCombobox
            value={selectedDocumentId ?? ""}
            onValueChange={(next) => setSelectedDocumentId(next || null)}
            options={documentOptions}
            aria-label="Target document"
            popupLabel="Choose a workspace document"
            searchLabel="Search workspace documents"
            listLabel="Workspace documents"
            placeholder="Select a workspace document…"
            searchPlaceholder="Search by title, path, or type…"
            emptyText="No matching documents."
            clearLabel="Clear selection"
            className="flex-[1_1_13rem]"
          />
        ) : (
          <Input
            aria-label="Target artifact ID"
            disabled={artifactsQuery.isLoading}
            value={customTarget}
            onChange={(e) => setCustomTarget(e.target.value)}
            placeholder={
              artifactsQuery.isLoading
                ? "Loading workspace documents…"
                : "Target artifact ID (e.g. feature-checkout)"
            }
            className="min-w-0 flex-[1_1_13rem]"
          />
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!target}
          onClick={addRelationship}
        >
          <PlusIcon data-icon="inline-start" />
          Link
        </Button>
      </div>
      {value.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {value.map((rel, index) => {
            const matched = availableArtifacts.find(
              (artifact) =>
                artifact.id === rel.target || artifact.path === rel.target,
            );
            return (
              <li
                key={`${rel.type}:${rel.target}:${index}`}
                className="flex items-center gap-2 rounded-md border bg-muted/30 px-2.5 py-1.5 text-sm"
              >
                {matched ? (
                  <RichOptionContent option={documentToRichOption(matched)} />
                ) : (
                  <span
                    className="min-w-0 flex-1 truncate font-mono text-xs"
                    title={rel.target}
                  >
                    {rel.target}
                  </span>
                )}
                <Badge variant="outline">{rel.type}</Badge>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={`Remove relationship ${rel.target}`}
                  onClick={() => onChange(value.filter((_, i) => i !== index))}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
