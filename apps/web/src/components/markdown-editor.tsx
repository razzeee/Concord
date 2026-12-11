import type { ComponentProps } from "react";
import remarkGfm from "remark-gfm";
import { Streamdown } from "streamdown";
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

const previewComponents = { img: () => null };

export function MarkdownPreview({
  markdown,
  className,
}: {
  markdown: string;
  className?: string;
}) {
  return (
    <div className={className}>
      <Streamdown
        mode="static"
        remarkPlugins={[remarkGfm]}
        components={previewComponents}
      >
        {markdown}
      </Streamdown>
    </div>
  );
}
