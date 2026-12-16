import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import {
  omitUndefined,
  questionOptionValue,
  type PendingQuestion,
  type QuestionAction,
} from "@concord/contracts";
import { usePostApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdQuestionsTaskIdRespond } from "@/api/generated/concord";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import { selectOption, type QuestionAnswer } from "@/lib/question-answers";
import { cn } from "@/lib/utils";

export function QuestionComposer({
  workspaceId,
  threadId,
  pending,
  canDelegate,
  attached,
  queue,
  modelPicker,
  queuedInputs,
  children,
  refresh,
  stop,
}: {
  workspaceId: string;
  threadId: string;
  pending: PendingQuestion;
  canDelegate: boolean;
  attached: boolean;
  refresh: () => void;
  stop: () => void;
  queue?:
    | {
        index: number;
        total: number;
        onPrev: () => void;
        onNext: () => void;
      }
    | undefined;
  modelPicker: ReactNode;
  queuedInputs: number;
  children: ReactNode;
}) {
  const [step, setStep] = useState(0);
  const promptRef = useRef<HTMLFieldSetElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [answers, setAnswers] = useState<QuestionAnswer[]>(() =>
    pending.questions.map((q) => ({ id: q.id, values: [] })),
  );
  const mutation =
    usePostApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdQuestionsTaskIdRespond(
      {
        mutation: { onSettled: refresh },
      },
    );
  const locked = mutation.isPending || mutation.isSuccess;
  const q = pending.questions[step]!;
  const answer = answers[step]!;
  function respond(data: QuestionAction) {
    if (!locked)
      mutation.mutate({
        workspaceId,
        threadId,
        taskId: pending.taskId,
        data:
          data.kind === "answered"
            ? {
                ...data,
                answers: data.answers.map((answer) => omitUndefined(answer)),
              }
            : data,
      });
  }
  function showStep(next: number) {
    setStep(next);
    const prompt = promptRef.current;
    if (
      next !== step &&
      prompt &&
      window.matchMedia("(prefers-reduced-motion: no-preference)").matches
    ) {
      const forward = next > step;
      const offset = forward !== prompt.matches(":dir(rtl)") ? 4 : -4;
      prompt.animate(
        [{ transform: `translateX(${offset}px)` }, { transform: "none" }],
        { duration: 240, easing: "ease-out" },
      );
    }
  }
  function advance(next: QuestionAnswer[]) {
    if (step < next.length - 1) return showStep(step + 1);
    const missing = next.findIndex(
      (a) => !a.values.length && !a.custom?.trim(),
    );
    if (missing !== -1) return showStep(missing);
    respond({
      kind: "answered",
      answers: next.map(({ id, values, custom }) =>
        custom?.trim() ? { id, values, custom: custom.trim() } : { id, values },
      ),
    });
  }
  function update(value: QuestionAnswer) {
    const next = answers.map((a, i) => (i === step ? value : a));
    setAnswers(next);
    return next;
  }
  function choose(index: number) {
    const option = q.options[index];
    if (!option || locked) return;
    const next = update(
      selectOption(answer, questionOptionValue(option), q.multiSelect),
    );
    if (!q.multiSelect) advance(next);
  }
  const shortcutStateRef = useRef({ collapsed, q, choose });
  shortcutStateRef.current = { collapsed, q, choose };
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      const {
        collapsed: isCollapsed,
        q: currentQuestion,
        choose: pick,
      } = shortcutStateRef.current;
      if (
        isCollapsed ||
        event.defaultPrevented ||
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        !/^[1-9]$/.test(event.key) ||
        document.querySelector(
          '[role="dialog"],[role="alertdialog"],dialog[open]',
        ) ||
        (event.target instanceof HTMLElement &&
          (event.target.isContentEditable ||
            event.target.closest(
              'textarea,input:not([type="checkbox"]):not([type="radio"]),select',
            )))
      )
        return;
      const index = Number(event.key) - 1;
      if (currentQuestion.options[index]) {
        event.preventDefault();
        pick(index);
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  return (
    <section
      aria-label="Pending question"
      className={cn(
        "min-w-0 rounded-xl border bg-card shadow-xs",
        attached && "rounded-t-none",
      )}
    >
      {queue && queue.total > 1 ? (
        <div className="flex items-center justify-between gap-2 border-b bg-muted/40 px-3 py-1 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">
            {queue.total} pending questions
          </span>
          <span className="flex items-center gap-0.5 tabular-nums">
            <Button
              type="button"
              size="icon-xxs"
              variant="ghost-muted"

              aria-label="Previous pending question"
              onClick={queue.onPrev}
            >
              <ChevronLeftIcon />
            </Button>
            <span>
              {queue.index + 1}/{queue.total}
            </span>
            <Button
              type="button"
              size="icon-xxs"
              variant="ghost-muted"

              aria-label="Next pending question"
              onClick={queue.onNext}
            >
              <ChevronRightIcon />
            </Button>
          </span>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-1 border-b px-2 py-1">
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? "Show question" : "Hide question"}
        </Button>
        <span className="me-auto text-xs tabular-nums">
          {step + 1}/{answers.length}
        </span>
        {answers.length > 1 && (
          <>
            <Button
              size="sm"
              variant="ghost"
              disabled={!step || locked}
              onClick={() => showStep(step - 1)}
            >
              Previous
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={step === answers.length - 1 || locked}
              onClick={() => showStep(step + 1)}
            >
              Next
            </Button>
          </>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={locked}
          onClick={() => respond({ kind: "dismissed" })}
        >
          Dismiss
        </Button>
      </div>
      {!collapsed && (
        <fieldset
          ref={promptRef}
          disabled={locked}
          className="max-h-[30dvh] min-w-0 overflow-auto px-3 py-2"
        >
          <legend className="pt-2 text-sm font-semibold wrap-anywhere">
            {q.header}
          </legend>
          <p className="mb-1 text-sm whitespace-pre-wrap wrap-anywhere">
            {q.question}
          </p>
          {canDelegate && pending.factual ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => respond({ kind: "delegate" })}
            >
              Let parent agent answer once
            </Button>
          ) : null}
          {q.options.map((o, i) => (
            <label
              key={questionOptionValue(o)}
              className="flex cursor-pointer items-baseline gap-2 rounded-md px-2 py-2 text-sm transition-colors hover:bg-muted has-checked:bg-primary/10 has-focus-visible:ring-2 has-focus-visible:ring-ring motion-reduce:transition-none"
            >
              <input
                type={q.multiSelect ? "checkbox" : "radio"}
                className="accent-primary"
                name={`question-${pending.taskId}-${step}`}
                checked={answer.values.includes(questionOptionValue(o))}
                onChange={() => choose(i)}
              />
              {i < 9 && (
                <kbd className="text-xs text-muted-foreground">{i + 1}</kbd>
              )}
              <span className="min-w-0 break-words">
                {o.label}
                {o.description && (
                  <small className="block text-xs leading-relaxed text-muted-foreground">
                    {o.description}
                  </small>
                )}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {collapsed ? (
        children
      ) : (
        <InputGroup attached className="has-disabled:opacity-100">
          <InputGroupTextarea
            aria-label="Custom answer"
            className="min-h-10 max-h-[20dvh] overflow-y-auto"
            disabled={!q.allowCustomAnswer || locked}
            rows={1}
            placeholder={
              q.allowCustomAnswer
                ? "Type your own answer…"
                : "Choose an option above"
            }
            value={answer.custom ?? ""}
            maxLength={4000}
            onChange={(e) =>
              update({
                ...answer,
                values:
                  !q.multiSelect && e.target.value.trim() ? [] : answer.values,
                custom: e.target.value,
              })
            }
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                answer.custom?.trim() &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                advance(answers);
              }
            }}
          />
          <InputGroupAddon align="block-end" className="flex-wrap">
            {modelPicker}
            {queuedInputs > 0 && (
              <InputGroupText>{queuedInputs} queued</InputGroupText>
            )}
            <InputGroupText className="me-auto">
              {locked ? "Sending response…" : "Awaiting your answer"}
            </InputGroupText>
            <InputGroupButton onClick={() => setCollapsed(true)}>
              Write a message
            </InputGroupButton>
            <InputGroupButton onClick={stop}>Stop run</InputGroupButton>
            <InputGroupButton
              variant="default"
              disabled={
                locked || (!answer.values.length && !answer.custom?.trim())
              }
              onClick={() => advance(answers)}
            >
              {step < answers.length - 1 ? "Continue" : "Send answer"}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      )}
      {mutation.isError && (
        <p role="alert" className="px-3 py-2 text-sm text-destructive">
          {mutation.error.message}
        </p>
      )}
    </section>
  );
}
