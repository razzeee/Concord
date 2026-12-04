import * as concord from "@/api/generated/concord";
import { useMemo, useState } from "react";
import {
  artifactRelationshipTypeSchema,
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
  const membersQuery = concord.useGetApiWorkspacesWorkspaceIdMembers(
    workspaceId,
    {
      query: {
        retry: false,
        staleTime: 60_000,
      },
    },
  );

  return useMemo(() => {
    const byEmail = new Map<
      string,
      { id: string; name: string; email: string; role?: string }
    >();
    for (const member of membersQuery.data ?? []) {
      byEmail.set(member.email.toLowerCase(), {
        id: member.id,
        name: member.name,
        email: member.email,
        role: member.role,
      });
    }
    const me = session.data?.user;
    if (me && !byEmail.has(me.email.toLowerCase())) {
      byEmail.set(me.email.toLowerCase(), {
        id: me.id,
        name: me.name,
        email: me.email,
      });
    }
    const list = [...byEmail.values()].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    return { list, byEmail, currentUserEmail: me?.email ?? "" };
  }, [membersQuery.data, session.data?.user]);
}

export function OwnerChips({
  workspaceId,
  owners,
  onSelectOwner,
}: {
  workspaceId: string;
  owners: string[];
  onSelectOwner?: (email: string) => void;
}) {
  const { byEmail } = useWorkspaceMembersDirectory(workspaceId);
  if (!owners.length) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {owners.map((email) => {
        const member = byEmail.get(email.toLowerCase());
        const label = member?.name || email;
        return onSelectOwner ? (
          <button
            key={email}
            type="button"
            title={email}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onSelectOwner(email);
            }}
            className="inline-flex items-center gap-1 rounded-full border bg-muted/40 px-2 py-0.5 text-[.68rem] font-medium text-foreground transition-colors hover:bg-muted"
          >
            <UserIcon className="size-2.5 text-muted-foreground" />
            <span>{label}</span>
          </button>
        ) : (
          <Badge
            key={email}
            variant="outline"
            title={email}
            className="gap-1 font-normal text-[.7rem]"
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
  const { list, byEmail } = useWorkspaceMembersDirectory(workspaceId);
  const [customEmail, setCustomEmail] = useState("");
  const normalizedSelected = new Set(value.map((e) => e.toLowerCase()));

  const toggle = (email: string) => {
    if (normalizedSelected.has(email.toLowerCase())) {
      onChange(
        value.filter((item) => item.toLowerCase() !== email.toLowerCase()),
      );
    } else {
      onChange([...value, email]);
    }
  };

  const addCustom = () => {
    const trimmed = customEmail.trim();
    if (!trimmed) return;
    if (!normalizedSelected.has(trimmed.toLowerCase())) {
      onChange([...value, trimmed]);
    }
    setCustomEmail("");
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {list.map((member) => {
          const active = normalizedSelected.has(member.email.toLowerCase());
          return (
            <button
              key={member.email}
              type="button"
              onClick={() => toggle(member.email)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors ${
                active
                  ? "border-primary bg-primary/10 font-medium text-foreground"
                  : "border-border bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground"
              }`}
            >
              <UserIcon className="size-3" />
              <span>{member.name}</span>
              <span className="text-[.68rem] opacity-70">{member.email}</span>
            </button>
          );
        })}
        {value
          .filter((email) => !byEmail.has(email.toLowerCase()))
          .map((email) => (
            <Badge key={email} variant="secondary" className="gap-1">
              <span>{email}</span>
              <button
                type="button"
                aria-label={`Remove ${email}`}
                onClick={() => toggle(email)}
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
          value={customEmail}
          onChange={(e) => setCustomEmail(e.target.value)}
          placeholder="Add another owner email (optional)..."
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
          disabled={!customEmail.trim()}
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
          <PlusIcon className="size-3.5" />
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
