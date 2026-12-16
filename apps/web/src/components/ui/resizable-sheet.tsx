import { useState, useSyncExternalStore, type ReactNode } from "react";
import { Group, Panel, Separator, usePanelRef } from "react-resizable-panels";
import { SheetContent } from "@/components/ui/sheet";

const desktopQuery = "(min-width: 40rem)";

function subscribe(listener: () => void) {
  const desktop = window.matchMedia(desktopQuery);
  desktop.addEventListener("change", listener);
  return () => desktop.removeEventListener("change", listener);
}

function savedWidth(widthKey: string) {
  try {
    const width = Number(localStorage.getItem(widthKey));
    if (Number.isFinite(width) && width >= 520) return width;
  } catch {}
  return 980;
}

export function ResizableSheetContent({
  children,
  widthKey,
  resizeLabel,
}: {
  children: ReactNode;
  widthKey: string;
  resizeLabel: string;
}) {
  const resizable = useSyncExternalStore(
    subscribe,
    () => window.matchMedia(desktopQuery).matches,
  );
  const panel = usePanelRef();
  const [width, setWidth] = useState(() => savedWidth(widthKey));
  return (
    <SheetContent className="gap-0 p-0 data-[side=right]:w-[96vw] data-[side=right]:sm:max-w-none sm:pointer-events-none sm:border-none sm:bg-transparent sm:shadow-none sm:[&>button]:pointer-events-auto">
      {resizable ? (
        <Group
          onLayoutChanged={(_, { isUserInteraction }) => {
            if (!isUserInteraction || !panel.current) return;
            const next = Math.round(panel.current.getSize().inPixels);
            setWidth(next);
            try {
              localStorage.setItem(widthKey, String(next));
            } catch {}
          }}
        >
          <Panel aria-hidden="true" />
          <Separator
            aria-label={resizeLabel}
            className="pointer-events-auto w-2 hover:bg-primary/60 focus:bg-primary active:bg-primary"
          />
          <Panel
            panelRef={panel}
            defaultSize={width}
            minSize={520}
            groupResizeBehavior="preserve-pixel-size"
            className="pointer-events-auto flex flex-col border-s bg-popover shadow-lg"
          >
            {children}
          </Panel>
        </Group>
      ) : (
        children
      )}
    </SheetContent>
  );
}
