import * as React from "react";
import {
  SliderControl,
  SliderIndicator,
  Slider as SliderRoot,
  SliderThumb,
  SliderTrack,
} from "@ui-sdk/react/slider";
import { cn } from "@/lib/utils";

function Slider({
  className,
  "aria-label": ariaLabel,
  min = 0,
  max = 100,
  ...props
}: React.ComponentProps<typeof SliderRoot>) {
  const values = props.value ?? props.defaultValue;
  const thumbCount = Array.isArray(values) ? values.length : 1;

  return (
    <SliderRoot
      className={cn("data-horizontal:w-full data-vertical:h-full", className)}
      min={min}
      max={max}
      thumbAlignment="edge"
      {...props}
    >
      <SliderControl className="relative flex w-full touch-none items-center select-none data-disabled:opacity-50 data-vertical:h-full data-vertical:min-h-40 data-vertical:w-auto data-vertical:flex-col">
        <SliderTrack className="relative grow overflow-hidden rounded-full bg-muted select-none data-horizontal:h-1.5 data-horizontal:w-full data-vertical:h-full data-vertical:w-1.5">
          <SliderIndicator className="bg-primary select-none data-horizontal:h-full data-vertical:w-full" />
        </SliderTrack>
        {Array.from({ length: thumbCount }, (_, index) => (
          <SliderThumb
            key={index}
            aria-label={ariaLabel}
            index={index}
            className="relative block size-3.5 shrink-0 rounded-full border border-ring bg-white ring-ring/50 transition-[color,box-shadow] select-none after:absolute after:-inset-2 hover:ring-3 focus-visible:ring-3 focus-visible:outline-hidden active:ring-3 disabled:pointer-events-none disabled:opacity-50"
          />
        ))}
      </SliderControl>
    </SliderRoot>
  );
}

export { Slider };
