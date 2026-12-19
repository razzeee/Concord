import { useState, useSyncExternalStore, type ReactNode } from "react";
import { Group, Panel, usePanelRef } from "react-resizable-panels";
import { ResizeHandle } from "@/components/ui/resize-handle";
import { cn } from "@/lib/utils";

const widthKey = "concord.diffSheetWidth";
const minDiffWidth = 480;
const splitScreen = window.matchMedia("(min-width: 80rem)");

function watchSplitScreen(update: () => void) {
  splitScreen.addEventListener("change", update);
  return () => splitScreen.removeEventListener("change", update);
}

export function useCanSplitWorkbench() {
  return useSyncExternalStore(watchSplitScreen, () => splitScreen.matches);
}

function savedWidth() {
  try {
    const width = Number(localStorage.getItem(widthKey));
    if (Number.isFinite(width) && width >= minDiffWidth) return width;
  } catch {}
  return "56%";
}

export function WorkbenchLayout({
  rail,
  conversation,
  fullscreen,
  onCloseDiff,
  children,
}: {
  rail: ReactNode;
  conversation: ReactNode;
  fullscreen: boolean;
  onCloseDiff: () => void;
  children: ReactNode;
}) {
  const panel = usePanelRef();
  const [width, setWidth] = useState(savedWidth);
  const diffOpen = Boolean(children);
  return (
    <Group
      className={cn(
        "min-h-0 flex-1 [contain:size]",
        diffOpen &&
          fullscreen &&
          "[&>:not(:last-child)]:hidden! [&>:last-child]:flex-1!",
      )}
      onLayoutChanged={(_, { isUserInteraction }) => {
        if (!isUserInteraction || !panel.current) return;
        const next = Math.round(panel.current.getSize().inPixels);
        setWidth(next);
        try {
          localStorage.setItem(widthKey, String(next));
        } catch {}
      }}
    >
      <Panel
        minSize={440}
        className={cn(
          "grid min-h-0 grid-cols-1 overflow-hidden",
          diffOpen
            ? "grid-rows-1 [&>aside]:hidden"
            : "grid-rows-[auto_minmax(0,1fr)] lg:grid-cols-[17rem_minmax(0,1fr)] lg:grid-rows-1",
        )}
      >
        {rail}
        {conversation}
      </Panel>
      {diffOpen && (
        <>
          <ResizeHandle
            aria-label="Resize diff panel"
            className="w-1.5"
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.defaultPrevented)
                onCloseDiff();
            }}
          />
          <Panel
            panelRef={panel}
            defaultSize={width}
            minSize={minDiffWidth}
            groupResizeBehavior="preserve-pixel-size"
          >
            {children}
          </Panel>
        </>
      )}
    </Group>
  );
}
