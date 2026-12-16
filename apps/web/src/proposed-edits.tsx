import { useEffect, useRef, useState } from "react";
import type { ArtifactType, StoryAssistance } from "@concord/contracts";
import { postApiWorkspacesWorkspaceIdChangesSuggest as suggest } from "@/api/generated/concord";
import { ConsultedSources } from "@/authoring-context";
import { Button } from "@/components/ui/button";

type Fields = Parameters<typeof suggest>[1]["fields"];
type Field = keyof Fields;
type Result = Awaited<ReturnType<typeof suggest>>;
type Selection = { field: Field; value: string; start: number; end: number };
type Edit = Result["edits"][number] & {
  start: number;
  decision?: "Accepted" | "Rejected" | undefined;
};
type Source = { assistance: StoryAssistance | undefined; requestId: string };
type Review = {
  previousSource: Source | undefined;
  requestId: string;
  result: Result;
  captured: Fields;
  edits: Edit[];
};
export function applyEdits(text: string, edits: Edit[]) {
  for (const edit of edits.toSorted((a, b) => b.start - a.start)) {
    text =
      text.slice(0, edit.start) +
      edit.after +
      text.slice(edit.start + edit.before.length);
  }
  return text;
}
function editedText({ captured, edits }: Review, field: Field) {
  return applyEdits(
    captured[field]!,
    edits.filter(
      (item) => item.field === field && item.decision === "Accepted",
    ),
  );
}
const labels = {
  title: "Title",
  description: "Description",
  acceptanceCriteria: "Acceptance criteria",
  markdown: "Markdown body",
};

export function ProposedEdits({
  workspaceId,
  requestId,
  type,
  baseRevision,
  fields,
  inputs,
  references = [],
  disabled = false,
  previousSource,
  apply,
}: {
  workspaceId: string;
  requestId: string;
  type: ArtifactType;
  baseRevision: string;
  fields: Fields;
  inputs: Record<string, Field>;
  references?: string[];
  disabled?: boolean;
  previousSource?: Source;
  apply: (
    field: Field,
    value: string,
    assistance: StoryAssistance | undefined,
    requestId: string,
  ) => void;
}) {
  const active = useRef<AbortController | null>(null);
  const controls = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<Selection>();
  useEffect(() => {
    const form = controls.current?.closest("form");
    function select({ target }: Event) {
      if (!(
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement
      ))
        return;
      const field = inputs[target.id];
      const { selectionStart: start, selectionEnd: end, value } = target;
      setSelection(
        field &&
          start !== null &&
          end !== null &&
          value.slice(start, end).trim()
          ? { field, start, end, value }
          : undefined,
      );
    }
    form?.addEventListener("select", select);
    form?.addEventListener("selectionchange", select, true);
    return () => {
      form?.removeEventListener("select", select);
      form?.removeEventListener("selectionchange", select, true);
    };
  }, [inputs]);
  useEffect(() => () => active.current?.abort(), []);
  const [pending, setPending] = useState(false);
  const [review, setReview] = useState<Review>();
  const [error, setError] = useState("");
  const conflict = Boolean(
    review &&
    (Object.keys(review.captured) as Field[]).some(
      (field) => fields[field] !== editedText(review, field),
    ),
  );
  function cancel() {
    active.current?.abort();
    active.current = null;
    setPending(false);
  }
  async function request(range?: Selection) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setError("");
    try {
      const input = range
        ? { [range.field]: range.value.slice(range.start, range.end) }
        : fields;
      const result = await suggest(
        workspaceId,
        { requestId, type, baseRevision, fields: input, references },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      const edits = result.edits.map((edit) => {
        const start = input[edit.field]?.indexOf(edit.before) ?? -1;
        if (start < 0) throw new Error();
        return { ...edit, start: start + (range?.start ?? 0) };
      });
      setReview({ result, edits, captured: fields, requestId, previousSource });
    } catch (e) {
      if (!controller.signal.aborted)
        setError(
          e instanceof Error && "status" in e
            ? e.message
            : "Could not suggest changes. Try again or keep writing.",
        );
    } finally {
      if (!controller.signal.aborted) cancel();
    }
  }
  function decide(edit: Edit, decision?: Edit["decision"]) {
    if (!review) return;
    const next = {
      ...review,
      edits: review.edits.map((item) =>
        item === edit ? { ...edit, decision } : item,
      ),
    };
    if (decision === "Accepted" || edit.decision === "Accepted") {
      if (conflict) return;
      const previous = next.edits.some((item) => item.decision === "Accepted")
        ? undefined
        : review.previousSource;
      apply(
        edit.field,
        editedText(next, edit.field),
        previous ? previous.assistance : review.result.assistance,
        previous?.requestId ?? review.requestId,
      );
    }
    setReview(next);
  }
  return (
    <div
      ref={controls}
      className="flex min-w-0 flex-wrap items-center gap-2 text-sm"
    >
      {pending ? (
        <Button type="button" size="sm" variant="outline" onClick={cancel}>
          Cancel suggestions
        </Button>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={
            disabled ||
            !baseRevision ||
            !Object.values(fields).some((text) => text.trim())
          }
          onClick={() => void request()}
        >
          Suggest changes
        </Button>
      )}
      {!pending && selection && fields[selection.field] === selection.value && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || !baseRevision}
          onClick={() => void request(selection)}
        >
          Suggest changes to selection
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
      {review && (
        <section
          aria-label="Proposed edits"
          className="grid w-full min-w-0 gap-3 rounded-lg border p-3 wrap-anywhere motion-safe:animate-in motion-safe:fade-in"
        >
          <div className="flex items-center justify-between">
            <h2 className="font-medium">Proposed edits</h2>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setReview(undefined)}
            >
              Dismiss
            </Button>
          </div>
          {conflict && (
            <p role="alert">
              The text changed. Compare these edits with your current text or
              ask for new suggestions.
            </p>
          )}
          {!review.edits.length && <p role="status">No changes suggested.</p>}
          {review.edits.map((edit, i) => (
            <div key={i} className="grid gap-1 border-t pt-2">
              <p className="text-xs font-medium text-muted-foreground">
                {labels[edit.field]}
              </p>
              <del className="whitespace-pre-wrap bg-destructive/10 px-2 py-1">
                {edit.before}
              </del>
              <ins className="whitespace-pre-wrap bg-primary/10 px-2 py-1 no-underline">
                {edit.after || "Delete this text"}
              </ins>
              <div className="flex items-center gap-2">
                {edit.decision ? (
                  <>
                    <span role="status">{edit.decision}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={
                        pending ||
                        disabled ||
                        (conflict && edit.decision === "Accepted")
                      }
                      onClick={() => decide(edit)}
                    >
                      Undo decision
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      disabled={pending || disabled || conflict}
                      onClick={() => decide(edit, "Accepted")}
                    >
                      Accept
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={pending}
                      onClick={() => decide(edit, "Rejected")}
                    >
                      Reject
                    </Button>
                  </>
                )}
              </div>
            </div>
          ))}
          <ConsultedSources result={review.result} />
        </section>
      )}
    </div>
  );
}
