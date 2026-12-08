import {
  artifactStatusSchema,
  capabilitySchema,
  draftArtifactInputSchema,
  type ContextDraft,
  type DraftArtifactInput,
} from "@concord/contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export type ConflictEntry = ContextDraft["conflicts"][number];
export type ConflictChoice = "mine" | "current";

const FIELD_LABELS: Record<string, string> = {
  title: "Title",
  status: "Status",
  type: "Type",
  owners: "Owners",
  capabilities: "Capabilities",
  relationships: "Relationships",
  targetRepositoryId: "Target repository",
  markdown: "Content",
  artifact: "Document",
  id: "Stable ID",
};

export function conflictFieldLabel(field: string): string {
  return FIELD_LABELS[field] ?? field;
}

type DiffLine = {
  kind: "same" | "add" | "remove";
  text: string;
};

function computeLineDiff(before: string, after: string): DiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length * b.length > 40_000) {
    return [
      ...a.map((text): DiffLine => ({ kind: "remove", text })),
      ...b.map((text): DiffLine => ({ kind: "add", text })),
    ];
  }
  const m = a.length;
  const n = b.length;
  const dp: Uint32Array[] = Array.from(
    { length: m + 1 },
    () => new Uint32Array(n + 1),
  );
  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        row[j] = nextRow[j + 1]! + 1;
      } else {
        row[j] = Math.max(nextRow[j]!, row[j + 1]!);
      }
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: "remove", text: a[i]! });
      i++;
    } else {
      out.push({ kind: "add", text: b[j]! });
      j++;
    }
  }
  while (i < m) out.push({ kind: "remove", text: a[i++]! });
  while (j < n) out.push({ kind: "add", text: b[j++]! });
  return out;
}

function formatReadableValue(field: string, value: unknown) {
  if (value === null || value === undefined) {
    return (
      <span className="italic text-muted-foreground">Not set (removed)</span>
    );
  }
  if (typeof value === "string") {
    if (!value.trim()) {
      return <span className="italic text-muted-foreground">Empty</span>;
    }
    if (field === "markdown" || value.includes("\n")) {
      return (
        <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded-md border border-border/60 bg-background/70 p-2.5 font-mono text-xs leading-relaxed text-foreground">
          {value}
        </pre>
      );
    }
    return <span className="font-medium text-foreground">{value}</span>;
  }
  const parsedRelationships =
    draftArtifactInputSchema.shape.relationships.safeParse(value);
  if (parsedRelationships.success) {
    if (parsedRelationships.data.length === 0) {
      return <span className="italic text-muted-foreground">None</span>;
    }
    return (
      <ul className="flex flex-col gap-1">
        {parsedRelationships.data.map((rel, idx) => (
          <li
            key={`${rel.type}:${rel.target}:${idx}`}
            className="flex flex-wrap items-center gap-1.5 font-mono text-xs"
          >
            <Badge variant="outline" className="text-[0.68rem]">
              {rel.type}
            </Badge>
            <span className="break-all text-foreground">{rel.target}</span>
          </li>
        ))}
      </ul>
    );
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return <span className="italic text-muted-foreground">None</span>;
    }
    return (
      <div className="flex flex-wrap gap-1.5">
        {value.map((item, idx) => (
          <Badge
            key={`${String(item)}:${idx}`}
            variant="secondary"
            className="text-xs"
          >
            {typeof item === "string" ? item : JSON.stringify(item)}
          </Badge>
        ))}
      </div>
    );
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return (
      <dl className="grid grid-cols-1 gap-1.5 text-xs">
        {Object.entries(record).map(([key, entry]) => (
          <div key={key} className="flex flex-wrap gap-1.5">
            <dt className="font-medium text-muted-foreground">
              {conflictFieldLabel(key)}:
            </dt>
            <dd className="min-w-0 break-words text-foreground">
              {typeof entry === "string"
                ? entry.length > 160
                  ? `${entry.slice(0, 160)}…`
                  : entry
                : Array.isArray(entry)
                  ? entry
                      .map((v) =>
                        typeof v === "string" ? v : JSON.stringify(v),
                      )
                      .join(", ") || "None"
                  : String(entry ?? "None")}
            </dd>
          </div>
        ))}
      </dl>
    );
  }
  return <span className="text-foreground">{String(value)}</span>;
}

function MarkdownDiffBlock({
  base,
  candidate,
  emptyLabel,
}: {
  base: string;
  candidate: string;
  emptyLabel: string;
}) {
  if (!candidate.trim()) {
    return <span className="italic text-muted-foreground">{emptyLabel}</span>;
  }
  const lines = computeLineDiff(base, candidate);
  return (
    <div className="max-h-60 overflow-auto rounded-md border border-border/70 bg-background/80 font-mono text-xs leading-relaxed">
      {lines.map((line, index) => (
        <div
          key={index}
          className={`whitespace-pre-wrap break-words px-2.5 py-0.5 ${
            line.kind === "add"
              ? "bg-success/12 text-foreground"
              : line.kind === "remove"
                ? "bg-destructive/12 text-muted-foreground line-through"
                : "text-muted-foreground"
          }`}
        >
          <span
            aria-hidden
            className="mr-2 inline-block w-3 select-none text-muted-foreground/70"
          >
            {line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " "}
          </span>
          {line.text || "\u00a0"}
        </div>
      ))}
    </div>
  );
}

function applyFieldPatch(
  artifact: DraftArtifactInput,
  field: string,
  chosen: unknown,
): DraftArtifactInput {
  switch (field) {
    case "id":
      return typeof chosen === "string"
        ? { ...artifact, id: chosen }
        : artifact;
    case "title":
      return { ...artifact, title: typeof chosen === "string" ? chosen : "" };
    case "targetRepositoryId":
      return {
        ...artifact,
        targetRepositoryId: typeof chosen === "string" ? chosen : null,
      };
    case "status": {
      const parsed = artifactStatusSchema.safeParse(chosen);
      return parsed.success ? { ...artifact, status: parsed.data } : artifact;
    }
    case "owners":
      return {
        ...artifact,
        owners: Array.isArray(chosen) ? chosen.map(String) : [],
      };
    case "capabilities": {
      const parsed = capabilitySchema.array().safeParse(chosen);
      return { ...artifact, capabilities: parsed.success ? parsed.data : [] };
    }
    case "relationships": {
      const parsed =
        draftArtifactInputSchema.shape.relationships.safeParse(chosen);
      return { ...artifact, relationships: parsed.success ? parsed.data : [] };
    }
    case "markdown":
      return {
        ...artifact,
        markdown: typeof chosen === "string" ? chosen : "",
      };
    default:
      return artifact;
  }
}

export function applyConflictChoice(
  artifact: DraftArtifactInput,
  conflict: ConflictEntry,
  choice: ConflictChoice,
): DraftArtifactInput {
  const chosen = choice === "mine" ? conflict.draft : conflict.current;
  if (conflict.field === "artifact") {
    if (chosen && typeof chosen === "object" && !Array.isArray(chosen)) {
      return Object.entries(chosen as Record<string, unknown>).reduce(
        (acc, [key, value]) =>
          value === undefined ? acc : applyFieldPatch(acc, key, value),
        artifact,
      );
    }
    return artifact;
  }
  return applyFieldPatch(artifact, conflict.field, chosen);
}

export function ConflictComparisonCard({
  draft,
  choices,
  onChoose,
  onChooseAll,
}: {
  draft: ContextDraft;
  choices: Record<string, ConflictChoice>;
  onChoose: (conflict: ConflictEntry, choice: ConflictChoice) => void;
  onChooseAll: (choice: ConflictChoice) => void;
}) {
  const canApplyCurrent = (conflict: ConflictEntry) =>
    !(conflict.field === "artifact" && conflict.current === null);
  const canApplyAllCurrent = draft.conflicts.every(canApplyCurrent);

  return (
    <Card className="h-fit ring-destructive/40">
      <CardHeader className="border-b border-border/70 pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="text-base font-semibold tracking-tight">
              Resolve {draft.conflicts.length}{" "}
              {draft.conflicts.length === 1 ? "overlap" : "overlaps"}
            </CardTitle>
            <CardDescription className="mt-1">
              The source moved to{" "}
              <code className="font-mono text-xs">
                {draft.conflictRevision?.slice(0, 7) ?? "latest"}
              </code>
              . Pick a version per field or fine-tune the merged result in the
              editor.
            </CardDescription>
          </div>
          {draft.conflicts.length > 1 ? (
            <div className="flex flex-wrap gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onChooseAll("mine")}
              >
                Use all mine
              </Button>
              {canApplyAllCurrent ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onChooseAll("current")}
                >
                  Use all current
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="pt-5">
        <ul className="flex flex-col gap-5">
          {draft.conflicts.map((conflict) => {
            const activeChoice = choices[conflict.field];
            const isMarkdown =
              conflict.field === "markdown" &&
              typeof conflict.base === "string" &&
              typeof conflict.draft === "string" &&
              typeof conflict.current === "string";
            const allowCurrent = canApplyCurrent(conflict);
            return (
              <li
                key={conflict.field}
                className="rounded-lg border border-border/80 bg-muted/20 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
                  <div className="flex items-center gap-2">
                    <Badge variant="outline">
                      {conflictFieldLabel(conflict.field)}
                    </Badge>
                    {activeChoice ? (
                      <span className="text-xs font-medium text-primary">
                        {activeChoice === "mine"
                          ? "Using your draft"
                          : "Using current source"}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant={activeChoice === "mine" ? "default" : "outline"}
                      onClick={() => onChoose(conflict, "mine")}
                    >
                      Use mine
                    </Button>
                    {allowCurrent ? (
                      <Button
                        type="button"
                        size="sm"
                        variant={
                          activeChoice === "current" ? "default" : "outline"
                        }
                        onClick={() => onChoose(conflict, "current")}
                      >
                        Use current
                      </Button>
                    ) : null}
                  </div>
                </div>

                {isMarkdown ? (
                  <div className="grid grid-cols-1 gap-3">
                    <div>
                      <p className="mb-1 text-xs font-medium text-muted-foreground">
                        Your draft vs. base
                      </p>
                      <MarkdownDiffBlock
                        base={conflict.base as string}
                        candidate={conflict.draft as string}
                        emptyLabel="Empty in your draft"
                      />
                    </div>
                    <div>
                      <p className="mb-1 text-xs font-medium text-muted-foreground">
                        Current source vs. base
                      </p>
                      <MarkdownDiffBlock
                        base={conflict.base as string}
                        candidate={conflict.current as string}
                        emptyLabel="Empty in current source"
                      />
                    </div>
                  </div>
                ) : (
                  <dl className="grid grid-cols-1 gap-2.5 text-xs">
                    <div className="rounded-md border border-border/60 bg-background/50 p-2.5">
                      <dt className="mb-1 text-[0.7rem] font-medium uppercase tracking-wide text-muted-foreground">
                        Your draft
                      </dt>
                      <dd>
                        {formatReadableValue(conflict.field, conflict.draft)}
                      </dd>
                    </div>
                    <div className="rounded-md border border-border/60 bg-background/50 p-2.5">
                      <dt className="mb-1 text-[0.7rem] font-medium uppercase tracking-wide text-muted-foreground">
                        Current source
                      </dt>
                      <dd>
                        {formatReadableValue(conflict.field, conflict.current)}
                      </dd>
                    </div>
                    <details className="text-xs">
                      <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                        Show original base value
                      </summary>
                      <div className="mt-1.5 rounded-md border border-border/60 bg-background/40 p-2.5">
                        {formatReadableValue(conflict.field, conflict.base)}
                      </div>
                    </details>
                  </dl>
                )}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
