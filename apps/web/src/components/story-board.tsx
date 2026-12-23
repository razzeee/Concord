import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  storyDeliverySchema,
  type ArtifactCollection,
} from "@werkli/contracts";
import { Button } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";

export const deliveryLabels = {
  "not-started": "Not started",
  "in-progress": "In progress",
  "in-review": "In review",
  done: "Done",
};

const statuses = storyDeliverySchema.shape.status.options;
type Story = ArtifactCollection["artifacts"][number];
let position:
  { key: string; left: number; top: number; page: number } | undefined;

function columnOffset(node: HTMLDivElement, index: number) {
  const first = node.children[0];
  const target = node.children[index];
  return first instanceof HTMLElement && target instanceof HTMLElement
    ? target.offsetLeft - first.offsetLeft
    : 0;
}

export function StoryBoard<T extends Story>({
  stories,
  filter,
  doneCount,
  expanded,
  toggleDone,
  positionKey,
  renderCard,
}: {
  stories: T[];
  filter: keyof typeof deliveryLabels | undefined;
  doneCount: number;
  expanded: boolean;
  toggleDone: (() => void) | undefined;
  positionKey: string;
  renderCard: (
    story: T,
    previous: T | undefined,
    next: T | undefined,
  ) => ReactNode;
}) {
  const board = useRef<HTMLDivElement>(null);
  const [column, setColumn] = useState(0);
  useLayoutEffect(() => {
    const node = board.current;
    const saved = position;
    if (!node) return;
    if (saved?.key !== positionKey) {
      if (filter && node.scrollWidth > node.clientWidth)
        node.scrollTo(columnOffset(node, statuses.indexOf(filter)), 0);
      return;
    }
    const frame = requestAnimationFrame(() => {
      node.scrollTo(saved.left, saved.top);
      window.scrollTo(0, saved.page);
      position = undefined;
    });
    return () => cancelAnimationFrame(frame);
  }, [positionKey, filter]);
  return (
    <>
      <div className="sm:hidden">
        <NativeSelect
          aria-label="Board column"
          value={statuses[column]}
          onChange={(event) => {
            const index = event.currentTarget.selectedIndex;
            const node = board.current;
            if (!node) return;
            setColumn(index);
            node.scrollTo(columnOffset(node, index), 0);
          }}
        >
          {statuses.map((status) => (
            <NativeSelectOption key={status} value={status}>
              {deliveryLabels[status]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      <div
        ref={board}
        role="region"
        aria-label="Story board"
        className="relative grid max-h-[72dvh] snap-x snap-mandatory auto-cols-[100%] grid-flow-col gap-3 overflow-auto pb-2 motion-safe:animate-in motion-safe:fade-in sm:auto-cols-[minmax(15rem,1fr)] sm:snap-none"
        onClickCapture={(event) => {
          if (event.target instanceof Element && event.target.closest("a")) {
            const node = event.currentTarget;
            position = {
              key: positionKey,
              left: node.scrollLeft,
              top: node.scrollTop,
              page: window.scrollY,
            };
          }
        }}
        onScroll={(event) => {
          const node = event.currentTarget;
          const stride = columnOffset(node, 1);
          if (stride) setColumn(Math.round(node.scrollLeft / stride));
        }}
      >
        {statuses.map((status) => {
          const cards = stories.filter(
            (story) => story.delivery?.status === status,
          );
          const count = status === "done" ? doneCount : cards.length;
          return (
            <section
              key={status}
              aria-label={deliveryLabels[status]}
              className="min-w-0 snap-start rounded-xl bg-muted/60 px-2 pb-2"
            >
              <div className="sticky top-0 z-10 flex min-h-12 items-center justify-between gap-1 rounded-t-xl bg-muted px-2">
                <h2 className="text-sm font-semibold">
                  {deliveryLabels[status]}{" "}
                  <span className="ms-1 text-xs tabular-nums text-muted-foreground">
                    {count}
                  </span>
                </h2>
                {status === "done" && toggleDone && count > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-expanded={expanded}
                    aria-label={`${expanded ? "Hide" : "Show"} done (${count})`}
                    onClick={toggleDone}
                  >
                    {expanded ? "Hide" : "Show"}
                  </Button>
                )}
              </div>
              <ul className="grid gap-2 pt-2">
                {cards.map((story, index) =>
                  renderCard(story, cards[index - 1], cards[index + 1]),
                )}
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}
