import { CodeBlockCopyButton } from "@/components/ui/code-block";

export function Revision({ value }: { value: string }) {
  if (!/^(?:[\da-f]{40}|[\da-f]{64})$/i.test(value))
    return <code>{value}</code>;
  return (
    <span className="inline-flex items-center gap-1 align-middle text-compact text-foreground/80">
      <code className="max-w-[13ch] truncate select-all" title={value}>
        {value}
      </code>
      <CodeBlockCopyButton
        value={value}
        aria-label={`Copy revision ${value}`}
      />
    </span>
  );
}
