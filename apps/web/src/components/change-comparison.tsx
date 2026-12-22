import type { DraftArtifactInput } from "@werkli/contracts";
import { ChevronRightIcon } from "lucide-react";
import { lazy, Suspense, type ReactNode } from "react";
import { MarkdownPreview } from "@/components/markdown-editor";
import { markdownBody } from "@/lib/page-primitives";

const UnifiedDiffViewer = lazy(
  () => import("@/components/unified-diff-viewer"),
);

const fields = {
  id: "Stable ID",
  type: "Type",
  title: "Title",
  status: "Artifact status",
  owners: "Owners",
  capabilities: "Capabilities",
  relationships: "Relationships",
  targetRepositoryId: "Application repository",
} as const;

function comparisonValue(
  artifact: DraftArtifactInput,
  field: keyof typeof fields,
) {
  if (field === "relationships")
    return artifact.relationships
      .map(({ type, target }) => JSON.stringify([type, target]))
      .sort();
  return artifact[field] ?? null;
}

function display(value: unknown): string {
  if (Array.isArray(value))
    return (
      value
        .map((item) =>
          typeof item === "string" ? item : `${item.type}: ${item.target}`,
        )
        .join("\n") || "None"
    );
  return String(value ?? "None");
}

function sections(markdown: string) {
  const sections = new Map<string, string[]>();
  let heading = "Document text";
  let fence = "";
  for (const line of markdown.split("\n")) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (
      marker &&
      (!fence || (marker[0] === fence[0] && marker.length >= fence.length))
    )
      fence = fence ? "" : marker;
    const title = !fence && line.match(/^#{1,6}\s+(.+)$/)?.[1];
    if (title) {
      if (sections.has(title)) return new Map([["Document text", markdown]]);
      heading = title;
      sections.set(heading, []);
    } else {
      if (!sections.has(heading)) sections.set(heading, []);
      sections.get(heading)!.push(line);
    }
  }
  return new Map(
    [...sections].map(([key, lines]) => [key, lines.join("\n").trim()]),
  );
}

function ComparisonDetails({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <details className="group border-t">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-1 py-2 font-medium hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground group-open:rotate-90 rtl:-scale-x-100 motion-safe:transition-transform"
        />
        {label}
      </summary>
      <div className="px-1 pt-1 pb-4">{children}</div>
    </details>
  );
}

export function ChangeComparison({
  before,
  after,
  diff,
  updating,
  previousLabel = updating ? "Previously submitted" : "Published version",
}: {
  before?: DraftArtifactInput | null | undefined;
  after: DraftArtifactInput;
  diff?: string;
  updating?: boolean;
  previousLabel?: string;
}) {
  const changes: {
    label: string;
    previous: ReactNode;
    proposed: ReactNode;
  }[] = [];
  if (before && diff !== "") {
    for (const [key, label] of Object.entries(fields)) {
      const field = key as keyof typeof fields;
      if (
        JSON.stringify(comparisonValue(before, field)) !==
        JSON.stringify(comparisonValue(after, field))
      )
        changes.push({
          label,
          previous: display(before[field]),
          proposed: display(after[field]),
        });
    }
    if (before.markdown !== after.markdown) {
      const old = sections(before.markdown),
        next = sections(after.markdown);
      for (const label of new Set([...old.keys(), ...next.keys()])) {
        const previous = old.get(label);
        const proposed = next.get(label);
        if (previous !== proposed)
          changes.push({
            label,
            previous: <MarkdownPreview markdown={previous ?? "Not present"} />,
            proposed: <MarkdownPreview markdown={proposed ?? "Removed"} />,
          });
      }
    }
  }
  const primaryDiff = before && changes.length === 0 ? diff : undefined;
  const document = (
    <MarkdownPreview className={markdownBody} markdown={after.markdown} />
  );
  return (
    <div className="@container flex min-w-0 flex-col gap-5">
      {changes.map(({ label, previous, proposed }) => (
        <section key={label}>
          <h3 className="mb-2 font-semibold wrap-anywhere">{label}</h3>
          <dl className="grid overflow-hidden rounded-lg border @sm:grid-cols-2">
            <div className="min-w-0 bg-muted/40 px-3 py-2.5">
              <dt className="mb-1 text-xs font-medium text-muted-foreground">
                {previousLabel}
              </dt>
              <dd className="wrap-anywhere whitespace-pre-wrap">{previous}</dd>
            </div>
            <div className="min-w-0 border-t bg-primary/5 px-3 py-2.5 @sm:border-s @sm:border-t-0">
              <dt className="mb-1 text-xs font-medium text-foreground">
                Proposed version
              </dt>
              <dd className="wrap-anywhere whitespace-pre-wrap">{proposed}</dd>
            </div>
          </dl>
        </section>
      ))}
      {before && changes.length === 0 && !diff && (
        <p className="text-muted-foreground">No changes.</p>
      )}
      {primaryDiff && (
        <section className="grid min-w-0 gap-2">
          <h3 className="font-semibold">Git diff</h3>
          <Suspense fallback={<p role="status">Loading Git diff...</p>}>
            <UnifiedDiffViewer diff={primaryDiff} />
          </Suspense>
        </section>
      )}
      {!before && (
        <section className="grid min-w-0 gap-3">
          <h3 className="font-heading text-xl leading-tight font-semibold tracking-tight wrap-anywhere">
            {after.title}
          </h3>
          <dl className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <dt className="text-xs font-medium text-muted-foreground">
              {fields.status}
            </dt>
            <dd className="text-xs font-medium">{after.status}</dd>
          </dl>
          {document}
        </section>
      )}
      <div>
        {before && (
          <ComparisonDetails label="Full proposed document">
            {document}
          </ComparisonDetails>
        )}
        {!before && (
          <ComparisonDetails label="Document details">
            <dl className="grid gap-3 @sm:grid-cols-2">
              {Object.entries(fields)
                .filter(
                  ([field]) =>
                    field !== "title" &&
                    field !== "status" &&
                    (field !== "targetRepositoryId" || after.type === "story"),
                )
                .map(([field, label]) => (
                  <div key={field}>
                    <dt className="mb-1 text-xs font-medium text-muted-foreground">
                      {label}
                    </dt>
                    <dd className="wrap-anywhere whitespace-pre-wrap">
                      {display(after[field as keyof typeof fields])}
                    </dd>
                  </div>
                ))}
            </dl>
          </ComparisonDetails>
        )}
        {diff && !primaryDiff && (
          <ComparisonDetails label="Exact Git diff">
            <pre className="rounded-md bg-muted/60 p-3 font-mono text-xs/5 wrap-anywhere whitespace-pre-wrap">
              {diff}
            </pre>
          </ComparisonDetails>
        )}
      </div>
    </div>
  );
}
