import { useMemo, useState } from "react";
import { WorkbenchActiveToolsTrace } from "@/components/workbench-live-activity";
import {
  BookOpenIcon,
  BotIcon,
  BrainIcon,
  Maximize2Icon,
  FilePenIcon,
  FileTextIcon,
  FolderOpenIcon,
  SearchIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
} from "@/components/ui/code-block";
import { MessageScrollerItem } from "@/components/ui/message-scroller";
import {
  Dialog,
  CodeDialogContent,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import type { GetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadId200View as InteractiveThreadView } from "@/api/generated/models";
import { summarizeTools, type TraceStep } from "@/lib/workbench-tool-trace";

const toolIcons = new Map([
  ["read", <FileTextIcon />],
  ["grep", <SearchIcon />],
  ["find", <SearchIcon />],
  ["ls", <FolderOpenIcon />],
  ["write", <FilePenIcon />],
  ["edit", <FilePenIcon />],
  ["bash", <TerminalIcon />],
  ["request_command", <TerminalIcon />],
  ["codemode", <WrenchIcon />],
  ["subagent", <BotIcon />],
  ["skill", <BookOpenIcon />],
  ["workspace_context", <BookOpenIcon />],
]);

function cleanToolOutput(raw: string): string {
  return raw
    .replace(/^<harness>\s*\n?/gm, "")
    .replace(/\n?<\/harness>\s*$/gm, "")
    .replace(
      /\/var\/lib\/(?:werkli|concord)-worktrees\/[a-f0-9-]+\/worktrees\/[a-f0-9-]+\//gi,
      "./",
    )
    .trim();
}

type LiveTools = Pick<InteractiveThreadView, "activeTools" | "nestedTools">;

export function WorkbenchToolTrace({
  id,
  steps,
  live,
}: {
  id: string;
  steps: TraceStep[];
  live?: LiveTools | undefined;
}) {
  const [groupOpen, setGroupOpen] = useState(false);
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const { summary, failures, lastTool } = useMemo(() => {
    const tools = steps.filter((step) => "toolName" in step);
    return {
      summary: summarizeTools(tools),
      failures: tools.filter((step) => step.failed).length,
      lastTool: tools.at(-1),
    };
  }, [steps]);
  const active =
    live?.nestedTools?.findLast((tool) => tool.status === "running") ??
    live?.activeTools.findLast((tool) => tool.status === "running") ??
    live?.activeTools.at(-1) ??
    live?.nestedTools?.at(-1);
  const grouped =
    steps.length + (live?.activeTools.length ?? 0) > 1 ||
    Boolean(live?.nestedTools?.length);
  const toolName = active?.name ?? lastTool?.toolName;
  const icon = toolName ? (
    (toolIcons.get(toolName) ?? <WrenchIcon />)
  ) : (
    <BrainIcon />
  );

  const renderTraceStep = (step: TraceStep) => {
    const onOpenChange = (open: boolean) => {
      if (open) setGroupOpen(true);
      setExpanded((previous) => {
        const next = new Set(previous);
        if (open) next.add(step.id);
        else next.delete(step.id);
        return next;
      });
    };
    return (
      <TraceCollapsible
        key={step.id}
        open={expanded.has(step.id)}
        onOpenChange={onOpenChange}
      >
        <TraceStepDetails step={step} />
      </TraceCollapsible>
    );
  };

  return (
    <MessageScrollerItem messageId={id}>
      <Trace className="gap-1.5 ps-1">
        <TraceCollapsible
          open={!grouped || groupOpen}
          onOpenChange={setGroupOpen}
        >
          {grouped ? (
            <TraceCollapsibleTrigger>
              <TraceLine
                size="xs"
                className="min-h-6"
                status={active?.status === "running" ? "running" : undefined}
              >
                <TraceIcon>{icon}</TraceIcon>
                <TraceTitle>
                  {active ? `${active.name} · ${active.status}` : summary}
                </TraceTitle>
                {failures > 0 ? (
                  <TraceDescription>{failures} failed</TraceDescription>
                ) : null}
              </TraceLine>
            </TraceCollapsibleTrigger>
          ) : null}
          <TraceCollapsibleContent
            className={grouped ? "" : "m-0 border-0 p-0"}
          >
            <Trace className="gap-1.5">
              {(!grouped || groupOpen) && steps.map(renderTraceStep)}
              {active && live ? (
                <WorkbenchActiveToolsTrace
                  activeTools={live.activeTools}
                  nestedTools={live.nestedTools}
                />
              ) : null}
            </Trace>
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
    </MessageScrollerItem>
  );
}

function TraceStepDetails({ step }: { step: TraceStep }) {
  if ("thought" in step) {
    const lineCount = step.thought.split("\n").length;
    return (
      <>
        <TraceCollapsibleTrigger>
          <TraceLine size="xs">
            <TraceIcon>
              <BrainIcon />
            </TraceIcon>
            <TraceTitle>Thought process</TraceTitle>
            <TraceDescription>
              {lineCount === 1
                ? `${step.thought.length} ${step.thought.length === 1 ? "character" : "characters"}`
                : `${lineCount} lines`}
            </TraceDescription>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <div className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-md border bg-muted/30 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
            {step.thought}
          </div>
        </TraceCollapsibleContent>
      </>
    );
  }
  const icon = toolIcons.get(step.toolName) ?? <WrenchIcon />;
  const cleanedResult =
    step.resultText !== undefined
      ? cleanToolOutput(step.resultText) || "(empty output)"
      : null;
  const combinedOutput =
    [
      step.argsText ? `$ ${step.toolName}\n${step.argsText}` : null,
      cleanedResult,
    ]
      .filter(Boolean)
      .join("\n\n---\n\n") || "(no details)";
  const copyValue = cleanedResult ?? step.argsText ?? "";
  const lines = combinedOutput.split("\n").length;
  const lineCountLabel = lines === 1 ? "1 line" : `${lines} lines`;
  return (
    <>
      <TraceCollapsibleTrigger>
        <TraceLine size="xs">
          <TraceIcon>{icon}</TraceIcon>
          <TraceTitle>{step.label}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <CodeBlock size="sm">
          <CodeBlockHeader>
            <span>{lineCountLabel}</span>
            <CodeBlockActions>
              <Dialog>
                <DialogTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Expand ${step.label}`}
                    />
                  }
                >
                  <Maximize2Icon />
                </DialogTrigger>
                <CodeDialogContent
                  fullscreen
                  title={step.label}
                  description={`${lineCountLabel} · ${step.toolName}`}
                >
                  <CodeBlock className="min-h-0 flex-1">
                    <CodeBlockActions>
                      <CodeBlockCopyButton value={copyValue} />
                    </CodeBlockActions>
                    <CodeBlockContent lineNumbers wrap>
                      {combinedOutput}
                    </CodeBlockContent>
                  </CodeBlock>
                </CodeDialogContent>
              </Dialog>
              <CodeBlockCopyButton value={copyValue} />
            </CodeBlockActions>
          </CodeBlockHeader>
          <CodeBlockContent wrap className="max-h-64">
            {combinedOutput}
          </CodeBlockContent>
        </CodeBlock>
      </TraceCollapsibleContent>
    </>
  );
}
