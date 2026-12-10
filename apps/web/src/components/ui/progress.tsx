"use client";

import * as ProgressPrimitive from "@ui-sdk/react/progress";
import type { ComponentProps, ReactNode } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const progressVariants = cva("group/progress flex flex-wrap", {
  variants: {
    size: {
      default: "gap-3",
      sm: "gap-1.5",
    },
  },
  defaultVariants: {
    size: "default",
  },
});

function Progress({
  className,
  children,
  size = "default",
  tone = "default",
  ...props
}: Omit<ComponentProps<typeof ProgressPrimitive.Progress>, "children"> &
  VariantProps<typeof progressVariants> & {
    children?: ReactNode;
    tone?: "default" | "warning" | "destructive";
  }) {
  return (
    <ProgressPrimitive.Progress
      data-slot="progress"
      data-size={size}
      data-tone={tone}
      className={cn(progressVariants({ size }), className)}
      {...props}
    >
      {children}
      <ProgressTrack>
        <ProgressIndicator />
      </ProgressTrack>
    </ProgressPrimitive.Progress>
  );
}

function ProgressTrack({
  className,
  ...props
}: ComponentProps<typeof ProgressPrimitive.ProgressTrack>) {
  return (
    <ProgressPrimitive.ProgressTrack
      className={cn(
        "relative flex h-1.5 w-full items-center overflow-x-hidden rounded-full bg-muted group-data-[size=sm]/progress:h-1",
        className,
      )}
      data-slot="progress-track"
      {...props}
    />
  );
}

function ProgressIndicator({
  className,
  ...props
}: ComponentProps<typeof ProgressPrimitive.ProgressIndicator>) {
  return (
    <ProgressPrimitive.ProgressIndicator
      data-slot="progress-indicator"
      className={cn(
        "h-full bg-primary transition-all group-data-[tone=destructive]/progress:bg-destructive group-data-[tone=warning]/progress:bg-warning",
        className,
      )}
      {...props}
    />
  );
}

function ProgressLabel({
  className,
  ...props
}: ComponentProps<typeof ProgressPrimitive.ProgressLabel>) {
  return (
    <ProgressPrimitive.ProgressLabel
      className={cn(
        "text-sm font-medium group-data-[size=sm]/progress:text-xs",
        className,
      )}
      data-slot="progress-label"
      {...props}
    />
  );
}

function ProgressValue({
  className,
  ...props
}: ComponentProps<typeof ProgressPrimitive.ProgressValue>) {
  return (
    <ProgressPrimitive.ProgressValue
      className={cn(
        "ml-auto text-sm text-muted-foreground tabular-nums group-data-[size=sm]/progress:font-mono group-data-[size=sm]/progress:text-xs",
        className,
      )}
      data-slot="progress-value"
      {...props}
    />
  );
}

export {
  Progress,
  ProgressTrack,
  ProgressIndicator,
  ProgressLabel,
  ProgressValue,
};
