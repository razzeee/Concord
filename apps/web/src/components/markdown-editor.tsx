import type { ComponentProps } from "react";
import remarkGfm from "remark-gfm";
import { Streamdown, type Components } from "streamdown";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

export function MarkdownSource({
  className,
  ...props
}: ComponentProps<typeof Textarea>) {
  return (
    <Textarea
      className={cn("min-h-72 font-mono text-sm", className)}
      {...props}
    />
  );
}

const previewComponents: Components = {
  img: ({ alt }) => (alt ? <span>{alt}</span> : null),
};

export function MarkdownPreview({
  markdown,
  className,
  showSource = false,
}: {
  markdown: string;
  className?: string;
  showSource?: boolean;
}) {
  return (
    <div className={cn("min-w-0 wrap-anywhere whitespace-normal", className)}>
      <Streamdown
        mode="static"
        skipHtml
        remarkPlugins={[remarkGfm]}
        components={previewComponents}
      >
        {markdown}
      </Streamdown>
      {showSource && (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer">View raw Markdown</summary>
          <pre className="mt-2 overflow-auto font-mono text-xs whitespace-pre-wrap">
            {markdown}
          </pre>
        </details>
      )}
    </div>
  );
}
