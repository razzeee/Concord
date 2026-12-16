import { useLayoutEffect, useRef, useState } from "react";
import { editableSections } from "@concord/context/editable";
import type { DraftArtifactInput, StoryAssistance } from "@concord/contracts";
import { postApiWorkspacesWorkspaceIdChangesSuggest as suggest } from "@/api/generated/concord";
import { ConsultedSources } from "@/authoring-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { applyEdits } from "@/proposed-edits";

type Request = Parameters<typeof suggest>[1];
type Field = keyof Request["fields"];
type Feedback = {
  questions: string[];
  citations: string[];
  assistance: StoryAssistance;
};
type Section = { field: Field; label: string; start: number; text: string };

function sections(fields: Request["fields"]): Section[] {
  const body: Section[] =
    fields.markdown === undefined
      ? [
          {
            field: "description",
            label: "Description",
            start: 0,
            text: fields.description!,
          },
          {
            field: "acceptanceCriteria",
            label: "Acceptance criteria",
            start: 0,
            text: fields.acceptanceCriteria!,
          },
        ]
      : editableSections(fields.markdown).map((section) => ({
          ...section,
          field: "markdown",
        }));
  body.push({ field: "title", label: "Title", start: 0, text: fields.title! });
  return body.filter((section) => section.text.trim());
}

export function RefineDraft({
  workspaceId,
  request,
  artifact,
  result,
  disabled,
  assistance,
  assistanceRequestId,
  apply,
}: {
  workspaceId: string;
  request: Request;
  artifact: Pick<DraftArtifactInput, "title" | "markdown">;
  result: Feedback;
  disabled: boolean;
  assistance: StoryAssistance | undefined;
  assistanceRequestId?: string;
  apply: (
    field: Field,
    value: string,
    source: StoryAssistance | undefined,
    sourceRequestId?: string,
  ) => void;
}) {
  const [feedback, setFeedback] = useState(result);
  const [instruction, setInstruction] = useState("");
  const [selection, setSelection] = useState(0);
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const active = useRef<AbortController | null>(null);
  const [undo, setUndo] = useState<{
    field: Field;
    before: string;
    after: string;
    feedback: Feedback;
    assistance: StoryAssistance | undefined;
    assistanceRequestId: string | undefined;
  }>();
  const { fields } = request;
  const options = sections(fields);
  const index = options[selection] ? selection : 0;
  const target = options[index];

  function cancel(message: string) {
    active.current?.abort();
    active.current = null;
    setPending(false);
    setNotice(message);
  }
  useLayoutEffect(() => {
    if (active.current)
      cancel("Your draft changed. Try again with the latest text.");
  }, [artifact, disabled, request.baseRevision, request.references]);
  useLayoutEffect(() => () => active.current?.abort(), []);

  async function refine() {
    if (!target || disabled || active.current || !instruction.trim()) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setNotice("");
    const { field, text, start } = target;
    const before = fields[field]!;
    try {
      const response = await suggest(
        workspaceId,
        {
          ...request,
          fields: { [field]: text },
          refinement: {
            instruction,
            questions: feedback.questions,
            current: fields,
          },
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      const edits = response.edits.map((edit) => {
        const offset = text.indexOf(edit.before);
        if (edit.field !== field || offset < 0) throw new Error();
        return { ...edit, start: start + offset };
      });
      const after = applyEdits(before, edits);
      if (field === "markdown") {
        const headings = editableSections(before);
        const updated = editableSections(after);
        if (
          headings.length !== updated.length ||
          headings.some(({ label }, i) => updated[i]?.label !== label)
        )
          throw new Error();
      }
      if (after === before) {
        setNotice("No changes suggested.");
        return;
      }
      apply(field, after, response.assistance, request.requestId);
      setUndo({
        field,
        before,
        after,
        feedback,
        assistance,
        assistanceRequestId,
      });
      setFeedback({
        ...response,
        questions: response.questions ?? feedback.questions,
      });
      setInstruction("");
      setNotice(`Updated ${target.label}.`);
    } catch {
      if (!controller.signal.aborted)
        setNotice("Could not refine this section. Try again or keep writing.");
    } finally {
      if (active.current === controller) {
        active.current = null;
        setPending(false);
      }
    }
  }

  return (
    <>
      {feedback.questions.length > 0 && (
        <div>
          <p className="font-medium">Open questions</p>
          <ul className="list-disc ps-5">
            {feedback.questions.map((question, i) => (
              <li key={i}>{question}</li>
            ))}
          </ul>
        </div>
      )}
      <div
        className="flex flex-wrap items-center gap-2"
        onChange={(event) => event.stopPropagation()}
      >
        <NativeSelect
          aria-label="Section to refine"
          className="max-w-full"
          value={index}
          disabled={pending || disabled}
          onChange={(event) => setSelection(Number(event.target.value))}
        >
          {options.map(({ label }, i) => (
            <option key={i} value={i}>
              {label}
            </option>
          ))}
        </NativeSelect>
        <Input
          aria-label="Follow-up"
          className="min-w-0 flex-auto basis-52"
          placeholder="Answer or request a change"
          value={instruction}
          maxLength={2000}
          disabled={pending || disabled}
          onChange={(event) => setInstruction(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void refine();
            }
          }}
        />
        {pending ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => cancel("Refinement cancelled.")}
          >
            Cancel refinement
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            disabled={disabled || !target || !instruction.trim()}
            onClick={() => void refine()}
          >
            Refine
          </Button>
        )}
        {undo && !pending && fields[undo.field] === undo.after && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={() => {
              const laterSource =
                assistance?.signature !== feedback.assistance.signature;
              apply(
                undo.field,
                undo.before,
                laterSource ? assistance : undo.assistance,
                laterSource ? assistanceRequestId : undo.assistanceRequestId,
              );
              setFeedback(undo.feedback);
              setUndo(undefined);
              setNotice("Refinement undone.");
            }}
          >
            Undo refinement
          </Button>
        )}
      </div>
      {notice && (
        <p
          role="status"
          key={notice}
          className="motion-safe:animate-in motion-safe:fade-in"
        >
          {notice}
        </p>
      )}
      <ConsultedSources result={feedback} />
    </>
  );
}
