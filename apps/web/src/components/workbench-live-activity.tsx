import { useEffect, useState } from "react";
import {
  AlertCircleIcon,
  CheckIcon,
  RefreshCwIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block";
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
import type {
  InteractiveActiveTool,
  InteractiveGenerationRetry,
  InteractiveNestedTool,
} from "@concord/contracts";
import {
  formatNestedToolStatus,
  formatRetryCountdown,
  groupNestedToolsByParent,
} from "@/lib/workbench-live-activity";

function mapToolStatus(
  status: string,
  isError?: boolean,
): "running" | "error" | "pending" | undefined {
  if (isError) return "error";
  if (status === "pending" || status === "sleeping" || status === "waiting") {
    return "pending";
  }
  if (status === "done") return undefined;
  return "running";
}

function NestedToolRow({ tool }: { tool: InteractiveNestedTool }) {
  const isError = Boolean(tool.summary?.isError);
  const traceStatus = mapToolStatus(tool.status, isError);
  const statusText = formatNestedToolStatus(tool);
  const detailText = tool.output ?? tool.summary?.error;
  const icon = isError ? (
    <AlertCircleIcon />
  ) : tool.status === "done" ? (
    <CheckIcon />
  ) : (
    <WrenchIcon />
  );

  if (detailText) {
    return (
      <TraceCollapsible
        defaultOpen={isError || tool.status === "running"}
        data-testid={`nested-tool-${tool.id}`}
      >
        <TraceCollapsibleTrigger>
          <TraceLine status={traceStatus} className="text-xs">
            <TraceIcon>{icon}</TraceIcon>
            <TraceTitle>{tool.name}</TraceTitle>
            <TraceDescription>{statusText}</TraceDescription>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <CodeBlock size="sm">
            <CodeBlockContent wrap className="max-h-64">
              {detailText}
            </CodeBlockContent>
          </CodeBlock>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    );
  }

  return (
    <TraceLine
      status={traceStatus}
      className="text-xs"
      data-testid={`nested-tool-${tool.id}`}
    >
      <TraceIcon>{icon}</TraceIcon>
      <TraceTitle>{tool.name}</TraceTitle>
      <TraceDescription>{statusText}</TraceDescription>
    </TraceLine>
  );
}

export function WorkbenchActiveToolsTrace({
  activeTools,
  nestedTools,
}: {
  activeTools: readonly InteractiveActiveTool[];
  nestedTools?: readonly InteractiveNestedTool[] | undefined;
}) {
  const { byParentId, orphanNestedTools } = groupNestedToolsByParent(
    activeTools,
    nestedTools,
  );

  return (
    <Trace className="gap-1.5 ps-1" data-testid="workbench-active-tools">
      {activeTools.map((tool) => {
        const children = byParentId.get(tool.id) ?? [];
        const hasBody = Boolean(tool.output) || children.length > 0;
        const traceStatus = mapToolStatus(tool.status);
        const description =
          children.length > 0
            ? `${tool.status} · ${children.length} nested`
            : tool.status;

        if (!hasBody) {
          return (
            <TraceLine
              key={tool.id}
              status={traceStatus}
              className="text-xs"
              data-testid={`active-tool-${tool.id}`}
            >
              <TraceIcon>
                <WrenchIcon />
              </TraceIcon>
              <TraceTitle>Running {tool.name}</TraceTitle>
              <TraceDescription>{description}</TraceDescription>
            </TraceLine>
          );
        }

        return (
          <TraceCollapsible
            key={tool.id}
            defaultOpen
            data-testid={`active-tool-${tool.id}`}
          >
            <TraceCollapsibleTrigger>
              <TraceLine status={traceStatus} className="text-xs">
                <TraceIcon>
                  <TerminalIcon />
                </TraceIcon>
                <TraceTitle>Running {tool.name}</TraceTitle>
                <TraceDescription>{description}</TraceDescription>
              </TraceLine>
            </TraceCollapsibleTrigger>
            <TraceCollapsibleContent className="flex flex-col gap-2">
              {tool.output ? (
                <CodeBlock size="sm">
                  <CodeBlockContent wrap className="max-h-64">
                    {tool.output}
                  </CodeBlockContent>
                </CodeBlock>
              ) : null}
              {children.length > 0 ? (
                <Trace
                  className="gap-1"
                  data-testid={`nested-tools-for-${tool.id}`}
                >
                  {children.map((nested) => (
                    <NestedToolRow key={nested.id} tool={nested} />
                  ))}
                </Trace>
              ) : null}
            </TraceCollapsibleContent>
          </TraceCollapsible>
        );
      })}
      {orphanNestedTools.map((nested) => (
        <NestedToolRow key={nested.id} tool={nested} />
      ))}
    </Trace>
  );
}

export function WorkbenchRetryBackoffBanner({
  retry,
}: {
  retry: InteractiveGenerationRetry;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [retry.at]);

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="workbench-retry-banner"
      className="flex min-w-0 items-start gap-2.5 rounded-lg border border-warning/30 bg-warning/5 px-3 py-2 text-xs text-foreground"
    >
      <RefreshCwIcon
        aria-hidden="true"
        className="mt-0.5 size-3.5 shrink-0 text-warning"
      />
      <div className="min-w-0 flex-1 flex flex-col gap-0.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
          <span className="font-medium">Waiting to retry model request</span>
          <span
            className="text-muted-foreground tabular-nums"
            data-testid="workbench-retry-countdown"
          >
            {formatRetryCountdown(retry.at, nowMs)}
          </span>
        </div>
        <p className="text-muted-foreground wrap-break-word">{retry.error}</p>
      </div>
    </div>
  );
}
