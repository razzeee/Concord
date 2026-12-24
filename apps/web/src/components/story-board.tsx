import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type HTMLAttributes,
} from "react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { storyTitle } from "@/story-order";
import type { Destination } from "./board-moves";
import type { useStoryPriority } from "./story-priority";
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
type Status = keyof typeof deliveryLabels;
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
  move,
  priority,
  renderCard,
}: {
  stories: T[];
  filter: keyof typeof deliveryLabels | undefined;
  doneCount: number;
  expanded: boolean;
  toggleDone: (() => void) | undefined;
  positionKey: string;
  move:
    ((story: T, target: Status, destination?: Destination) => void) | undefined;
  priority: ReturnType<typeof useStoryPriority>;
  renderCard: (
    story: T,
    drag: HTMLAttributes<HTMLLIElement>,
    actions: ReactNode,
  ) => ReactNode;
}) {
  const board = useRef<HTMLDivElement>(null);
  const [column, setColumn] = useState(0);
  const [dragging, setDragging] = useState<{
    story: T;
    move: typeof move;
  }>();
  const [over, setOver] = useState<Status>();
  const [choice, setChoice] = useState<{
    story: T;
    move: NonNullable<typeof move>;
    target: Status;
    destination?: Destination;
    cards: T[];
  }>();
  function canMove(source: T) {
    const current = stories.find((story) => story.path === source.path);
    return (
      !!move &&
      !!current?.delivery &&
      !current.delivery.pending &&
      !current.delivery.uncertain
    );
  }
  const dragMove =
    dragging && canMove(dragging.story) ? dragging.move : undefined;
  const destinations =
    choice?.cards
      .filter(
        (card) =>
          card.delivery?.status === choice.target && card.priority && card.id,
      )
      .flatMap((anchor) =>
        (["before", "after"] as const).map((side) => ({ anchor, side })),
      ) ?? [];
  function clearDrag() {
    setDragging(undefined);
    setOver(undefined);
  }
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
      {choice && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setChoice(undefined);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Move story</DialogTitle>
              <DialogDescription>{storyTitle(choice.story)}</DialogDescription>
            </DialogHeader>
            <label className="grid gap-2 text-sm font-medium">
              Column
              <NativeSelect
                aria-label="Column"
                className="w-full"
                value={choice.target}
                onChange={(event) =>
                  setChoice({
                    story: choice.story,
                    move: choice.move,
                    cards: choice.cards,
                    target: storyDeliverySchema.shape.status.parse(
                      event.currentTarget.value,
                    ),
                  })
                }
              >
                {statuses
                  .filter((status) => status !== choice.story.delivery?.status)
                  .map((status) => (
                    <NativeSelectOption key={status} value={status}>
                      {deliveryLabels[status]}
                    </NativeSelectOption>
                  ))}
              </NativeSelect>
            </label>
            <label className="grid min-w-0 gap-2 text-sm font-medium">
              Position
              <NativeSelect
                aria-label="Position"
                className="w-full min-w-0"
                key={choice.target}
                onChange={(event) => {
                  const { story, cards, target } = choice;
                  const destination =
                    destinations[event.currentTarget.selectedIndex - 1];
                  setChoice({
                    story,
                    move: choice.move,
                    cards,
                    target,
                    ...(destination && { destination }),
                  });
                }}
              >
                <NativeSelectOption value="">Top of column</NativeSelectOption>
                {destinations.map(({ anchor, side }) => (
                  <NativeSelectOption
                    key={`${anchor.id}-${side}`}
                    value={`${side}:${anchor.id}`}
                  >
                    {side === "before" ? "Before" : "After"}{" "}
                    {storyTitle(anchor)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </label>
            <DialogFooter>
              <Button variant="outline" onClick={() => setChoice(undefined)}>
                Cancel
              </Button>
              <Button
                disabled={!canMove(choice.story)}
                onClick={() => {
                  choice.move(choice.story, choice.target, choice.destination);
                  setChoice(undefined);
                }}
              >
                Move
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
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
              onDragOver={(event) => {
                if (
                  !dragging ||
                  !dragMove ||
                  dragging.story.delivery?.status === status
                )
                  return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setOver(status);
              }}
              onDragLeave={(event) => {
                if (
                  !event.currentTarget.contains(
                    event.relatedTarget as Node | null,
                  )
                )
                  setOver(undefined);
              }}
              onDrop={(event) => {
                if (!dragging || !dragMove) return;
                event.preventDefault();
                const items =
                  event.currentTarget.querySelectorAll(":scope > ul > li");
                const previous = cards.findLast((_, i) => {
                  const bounds = items[i]?.getBoundingClientRect();
                  return bounds && event.clientY >= bounds.bottom;
                });
                dragMove(
                  dragging.story,
                  status,
                  previous ? { anchor: previous, side: "after" } : undefined,
                );
                clearDrag();
              }}
              data-target={over === status || undefined}
              className="min-w-0 snap-start rounded-xl bg-muted/60 px-2 pb-2 data-target:bg-primary/10 data-target:ring-2 data-target:ring-primary data-target:ring-inset motion-safe:transition-colors"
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
                {cards.map((story, index) => {
                  const reorder = priority.drag(
                    story,
                    dragging?.story,
                    dragging &&
                      dragMove &&
                      dragging.story.delivery?.status !== status
                      ? (side) => {
                          dragMove(dragging.story, status, {
                            anchor: story,
                            side,
                          });
                          clearDrag();
                        }
                      : undefined,
                  );
                  const enabled =
                    !!move &&
                    !story.delivery?.pending &&
                    !story.delivery?.uncertain;
                  return renderCard(
                    story,
                    {
                      ...reorder,
                      draggable: enabled || !!reorder,
                      onDragStart(event) {
                        if (!enabled && !reorder) return;
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData("text/plain", story.path);
                        setDragging({
                          story,
                          move: enabled ? move : undefined,
                        });
                      },
                      onDragEnd: clearDrag,
                    },
                    <>
                      {enabled &&
                        statuses.map(
                          (target) =>
                            target !== status && (
                              <DropdownMenuItem
                                key={target}
                                onSelect={() => move(story, target)}
                              >
                                {status === "done" && target === "in-progress"
                                  ? "Reopen"
                                  : `Move to ${deliveryLabels[target]}`}
                              </DropdownMenuItem>
                            ),
                        )}
                      {priority.menu(story, cards[index - 1], cards[index + 1])}
                      {enabled && story.priority && (
                        <DropdownMenuItem
                          onSelect={() =>
                            setChoice({
                              story,
                              move,
                              target: statuses.find(
                                (target) => target !== status,
                              )!,
                              cards: stories,
                            })
                          }
                        >
                          Choose position
                        </DropdownMenuItem>
                      )}
                    </>,
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}
