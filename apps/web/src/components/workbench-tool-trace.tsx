import { useMemo, useState } from "react";
import { WorkbenchActiveToolsTrace } from "@/components/workbench-live-activity";
import {
  BookOpenIcon,
  BotIcon,
  BrainIcon,
  ChevronRightIcon,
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
} from "@/components/ui/code-block";
import { MessageScrollerItem } from "@/components/ui/message-scroller";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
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
      /\/var\/lib\/concord-worktrees\/[a-f0-9-]+\/worktrees\/[a-f0-9-]+\//gi,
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
  const [openSteps, setOpenSteps] = useState(
    () => new Map<string, "inline" | "sheet">(),
  );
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
    if ("thought" in step) {
      const lineCount = step.thought.split("\n").length;
      return (
        <TraceCollapsible
          key={step.id}
          onOpenChange={(open) => {
            if (open) setGroupOpen(true);
          }}
        >
          <TraceCollapsibleTrigger>
            <TraceLine className="text-xs">
              <TraceIcon>
                <BrainIcon />
              </TraceIcon>
              <TraceTitle>Thought process</TraceTitle>
              <TraceDescription>
                {lineCount === 1
                  ? `${step.thought.length} chars`
                  : `${lineCount} lines`}
              </TraceDescription>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent>
            <div className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-md border bg-muted/30 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
              {step.thought}
            </div>
          </TraceCollapsibleContent>
        </TraceCollapsible>
      );
    }
    const icon = toolIcons.get(step.toolName) ?? <WrenchIcon />;
    const cleanedResult =
      step.resultText !== undefined
        ? cleanToolOutput(step.resultText) || "(empty output)"
        : null;
    const combinedOutput = [
      step.argsText ? `$ ${step.toolName}\n${step.argsText}` : null,
      cleanedResult,
    ]
      .filter(Boolean)
      .join("\n\n---\n\n");
    const isLongOutput =
      combinedOutput.length > 900 || combinedOutput.split("\n").length > 24;
    const openAs = openSteps.get(step.id);
    const presentation = openAs ?? (isLongOutput ? "sheet" : "inline");
    const setStepOpen = (open: boolean) => {
      if (open) setGroupOpen(true);
      setOpenSteps((previous) => {
        const next = new Map(previous);
        if (open) next.set(step.id, presentation);
        else next.delete(step.id);
        return next;
      });
    };
    if (presentation === "sheet") {
      return (
        <Sheet
          key={step.id}
          open={openAs !== undefined}
          onOpenChange={setStepOpen}
        >
          <SheetTrigger>
            <TraceLine className="text-xs">
              <TraceIcon>{icon}</TraceIcon>
              <TraceTitle>{step.label}</TraceTitle>
              <TraceIcon>
                <ChevronRightIcon />
              </TraceIcon>
            </TraceLine>
          </SheetTrigger>
          <SheetContent className="data-[side=right]:w-[90vw] data-[side=right]:sm:max-w-2xl">
            <SheetHeader>
              <SheetTitle className="font-mono text-sm">
                {step.label}
              </SheetTitle>
              <SheetDescription>
                {combinedOutput.split("\n").length} lines · {step.toolName}
              </SheetDescription>
            </SheetHeader>
            <CodeBlock size="sm" className="mx-4 mb-4 w-auto">
              <CodeBlockActions>
                <CodeBlockCopyButton
                  value={cleanedResult ?? step.argsText ?? ""}
                />
              </CodeBlockActions>
              <CodeBlockContent lineNumbers wrap className="max-h-[75dvh]">
                {combinedOutput}
              </CodeBlockContent>
            </CodeBlock>
          </SheetContent>
        </Sheet>
      );
    }
    return (
      <TraceCollapsible
        key={step.id}
        open={openAs !== undefined}
        onOpenChange={setStepOpen}
      >
        <TraceCollapsibleTrigger>
          <TraceLine className="text-xs">
            <TraceIcon>{icon}</TraceIcon>
            <TraceTitle>{step.label}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <CodeBlock size="sm">
            <CodeBlockActions>
              <CodeBlockCopyButton
                value={cleanedResult ?? step.argsText ?? ""}
              />
            </CodeBlockActions>
            <CodeBlockContent wrap className="max-h-64">
              {combinedOutput || "(no details)"}
            </CodeBlockContent>
          </CodeBlock>
        </TraceCollapsibleContent>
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
                className="min-h-6 text-xs"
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
