import { Separator, type SeparatorProps } from "react-resizable-panels";
import { cn } from "@/lib/utils";

export function ResizeHandle({ className, ...props }: SeparatorProps) {
  return (
    <Separator
      {...props}
      className={cn(
        "bg-border/60 hover:bg-primary/60 focus:bg-primary active:bg-primary",
        className,
      )}
    />
  );
}
