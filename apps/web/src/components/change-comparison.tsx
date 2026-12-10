import type { DraftArtifactInput } from "@concord/contracts";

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

export function ChangeComparison({
  before,
  after,
  diff,
  updating,
  previousLabel = updating ? "Previously submitted" : "Published",
}: {
  before?: DraftArtifactInput | null | undefined;
  after: DraftArtifactInput;
  diff?: string;
  updating?: boolean;
  previousLabel?: string;
}) {
  const changes: { label: string; previous: string; proposed: string }[] = [];
  if (before) {
    for (const [key, label] of Object.entries(fields)) {
      const field = key as keyof typeof fields;
      if (JSON.stringify(before[field]) !== JSON.stringify(after[field]))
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
        if (old.get(label) !== next.get(label))
          changes.push({
            label,
            previous: old.get(label) ?? "Not present",
            proposed: next.get(label) ?? "Removed",
          });
      }
    }
  }
  return (
    <div className="flex flex-col gap-4">
      {changes.map(({ label, previous, proposed }) => (
        <section key={label}>
          <h3 className="mb-2 font-semibold">{label}</h3>
          <div className="border-s-2 border-primary ps-4">
            <p className="text-sm text-muted-foreground">{previousLabel}</p>
            <p className="mb-3 whitespace-pre-wrap break-words">{previous}</p>
            <p className="text-sm text-muted-foreground">Proposed</p>
            <p className="whitespace-pre-wrap break-words">{proposed}</p>
          </div>
        </section>
      ))}
      {before && changes.length ? (
        <details>
          <summary>Read the full proposed document</summary>
          <p className="whitespace-pre-wrap break-words">{after.markdown}</p>
        </details>
      ) : (
        <section>
          <h3 className="font-semibold">{after.title}</h3>
          <p className="whitespace-pre-wrap break-words">{after.markdown}</p>
          {!before && (
            <dl className="grid gap-2">
              {Object.entries(fields)
                .filter(
                  ([field]) =>
                    field !== "title" &&
                    (field !== "targetRepositoryId" || after.type === "story"),
                )
                .map(([field, label]) => (
                  <div key={field}>
                    <dt className="text-sm text-muted-foreground">{label}</dt>
                    <dd className="whitespace-pre-wrap">
                      {display(after[field as keyof typeof fields])}
                    </dd>
                  </div>
                ))}
            </dl>
          )}
        </section>
      )}
      {diff !== undefined && (
        <details>
          <summary>Exact Git diff</summary>
          <pre className="whitespace-pre-wrap break-words">
            {diff || "No changes"}
          </pre>
        </details>
      )}
    </div>
  );
}
