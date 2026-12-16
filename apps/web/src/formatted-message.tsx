import { Badge } from "@/components/ui/badge";
import type { ReactNode } from "react";

const webUrlPattern = /\bhttps?:\/\/[^\s<>"`]+/gi;

function linkWebUrls(text: string): ReactNode {
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(webUrlPattern)) {
    let href = match[0].replace(/[.,!?;:]+$/, "");
    const unmatchedClosings =
      (href.match(/\)/g)?.length ?? 0) - (href.match(/\(/g)?.length ?? 0);
    const trailingClosings = href.match(/\)+$/)?.[0].length ?? 0;
    const trimCount = Math.min(unmatchedClosings, trailingClosings);
    if (trimCount > 0) href = href.slice(0, -trimCount);
    if (!URL.canParse(href)) continue;

    parts.push(
      text.slice(cursor, match.index),
      <a
        key={match.index}
        href={href}
        target="_blank"
        rel="noreferrer"
        className="text-primary underline underline-offset-2"
      >
        {href}
      </a>,
    );
    cursor = match.index + href.length;
  }
  parts.push(text.slice(cursor));
  return parts;
}

export function splitInstruction(text: string): {
  headline: string;
  details: string;
} {
  const lines = text.split(/\r?\n/);
  const firstIdx = lines.findIndex((line) => line.trim().length > 0);
  if (firstIdx === -1) return { headline: text, details: "" };
  const headline = lines[firstIdx]!.trim();
  const details = lines
    .slice(firstIdx + 1)
    .join("\n")
    .trim();
  return { headline, details };
}

type StructuredFindingBullet = {
  severity: string;
  location: string;
  title: string;
  body: string;
};

function parseFindingBullet(item: string): StructuredFindingBullet | null {
  // Matches: [high] README.md:1-3 — Title: Body
  const match =
    /^\[(critical|high|medium|low|info)\]\s+([^\s—-]+)\s+[—-]\s+([^:]+):\s*(.*)$/i.exec(
      item.trim(),
    );
  if (!match) return null;
  return {
    severity: match[1]!.toLowerCase(),
    location: match[2]!,
    title: match[3]!.trim(),
    body: match[4]!.trim(),
  };
}

function severityVariant(
  severity: string,
): "destructive" | "secondary" | "outline" {
  if (severity === "critical" || severity === "high") return "destructive";
  if (severity === "medium") return "secondary";
  return "outline";
}

export function FormattedMessage({
  text,
  className = "",
  linkUrls = false,
}: {
  text: string;
  className?: string;
  linkUrls?: boolean;
}) {
  "use memo";

  const renderText = linkUrls ? linkWebUrls : (value: string) => value;
  const lines = text.split(/\r?\n/);
  const blocks: Array<
    { kind: "paragraph"; lines: string[] } | { kind: "list"; items: string[] }
  > = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const bulletMatch = /^[-*•]\s+(.*)$/.exec(trimmed);
    if (bulletMatch) {
      const last = blocks[blocks.length - 1];
      if (last && last.kind === "list") {
        last.items.push(bulletMatch[1]!);
      } else {
        blocks.push({ kind: "list", items: [bulletMatch[1]!] });
      }
    } else {
      const last = blocks[blocks.length - 1];
      if (last && last.kind === "paragraph") {
        last.lines.push(trimmed);
      } else {
        blocks.push({ kind: "paragraph", lines: [trimmed] });
      }
    }
  }

  return (
    <div
      className={`flex flex-col gap-3 wrap-anywhere leading-relaxed ${className}`}
    >
      {blocks.map((block, idx) =>
        block.kind === "list" ? (
          <ul key={idx} className="flex flex-col gap-2.5">
            {block.items.map((item, itemIdx) => {
              const structured = parseFindingBullet(item);
              if (structured) {
                return (
                  <li
                    key={itemIdx}
                    className="rounded-sm border bg-card/60 p-3 text-sm"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        variant={severityVariant(structured.severity)}
                        className="text-3xs uppercase"
                      >
                        {structured.severity}
                      </Badge>
                      <code className="font-mono text-xs text-muted-foreground">
                        {structured.location}
                      </code>
                    </div>
                    <p className="mt-1.5 font-medium text-foreground">
                      {renderText(structured.title)}
                    </p>
                    {structured.body ? (
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        {renderText(structured.body)}
                      </p>
                    ) : null}
                  </li>
                );
              }
              return (
                <li
                  key={itemIdx}
                  className="ml-5 list-disc whitespace-pre-wrap"
                >
                  {renderText(item)}
                </li>
              );
            })}
          </ul>
        ) : (
          <p key={idx} className="whitespace-pre-wrap">
            {block.lines.map((line, index) => (
              <span key={index}>
                {index > 0 && "\n"}
                {/^\/[a-z0-9-]+\/workbench\/\d+\?message=\d+\.[a-f0-9]{64}$/.test(
                  line,
                ) ? (
                  <a className="text-primary underline" href={line}>
                    Open source message
                  </a>
                ) : (
                  renderText(line)
                )}
              </span>
            ))}
          </p>
        ),
      )}
    </div>
  );
}
