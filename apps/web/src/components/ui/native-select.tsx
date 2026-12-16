import * as React from "react";

import { cn } from "@/lib/utils";
import { ChevronDownIcon } from "lucide-react";

type NativeSelectProps = Omit<React.ComponentProps<"select">, "size"> & {
  size?: "sm" | "default";
};

function NativeSelect({
  className,
  size = "default",
  multiple,
  ...props
}: NativeSelectProps) {
  return (
    <div
      className={cn(
        "group/native-select relative w-fit has-[select:disabled]:opacity-50",
        className,
      )}
      data-slot="native-select-wrapper"
      data-size={size}
    >
      <select
        data-slot="native-select"
        data-size={size}
        className="h-8 w-full min-w-0 appearance-none rounded-[5px] border border-input bg-card py-1 pe-8 ps-2.5 text-base md:text-sm transition-colors outline-none select-none selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:cursor-not-allowed aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 data-[size=sm]:h-7 data-[size=sm]:rounded-[min(var(--radius-md),10px)] data-[size=sm]:py-0.5 [&[multiple]]:h-auto [&[multiple]]:p-1 [&[multiple]]:select-auto [&[multiple]]:[scrollbar-width:thin] [&[multiple]_option]:rounded-[3px] [&[multiple]_option]:px-2 [&[multiple]_option]:py-1 [&[multiple]_option]:bg-transparent [&[multiple]_option]:text-foreground [&[multiple]_option:hover]:bg-accent [&[multiple]_option:checked]:bg-primary [&[multiple]_option:checked]:text-primary-foreground [&[multiple]_option:checked]:font-medium dark:bg-muted dark:hover:bg-accent dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40"
        multiple={multiple}
        size={multiple ? 4 : undefined}
        {...props}
      />
      {multiple ? null : (
        <ChevronDownIcon
          className="pointer-events-none absolute top-1/2 end-2.5 size-4 -translate-y-1/2 text-muted-foreground select-none"
          aria-hidden="true"
          data-slot="native-select-icon"
        />
      )}
    </div>
  );
}

function NativeSelectOption({
  className,
  ...props
}: React.ComponentProps<"option">) {
  return (
    <option
      data-slot="native-select-option"
      className={cn("bg-[Canvas] text-[CanvasText]", className)}
      {...props}
    />
  );
}

function NativeSelectOptGroup({
  className,
  ...props
}: React.ComponentProps<"optgroup">) {
  return (
    <optgroup
      data-slot="native-select-optgroup"
      className={cn("bg-[Canvas] text-[CanvasText]", className)}
      {...props}
    />
  );
}

export { NativeSelect, NativeSelectOptGroup, NativeSelectOption };
