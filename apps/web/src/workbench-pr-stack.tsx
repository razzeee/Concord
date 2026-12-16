import { useRef, useState, type ReactNode } from "react";
import { DragDropProvider } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpIcon,
  ArrowDownIcon,
  GitPullRequestIcon,
  GripVerticalIcon,
} from "lucide-react";
import * as concord from "@/api/generated/concord";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
} from "@/components/ui/dialog";
import { browserForgeUrl } from "@/lib/git-forge";

function StackItem({
  number,
  index,
  movable,
  pending,
  children,
}: {
  number: number;
  index: number;
  movable: boolean;
  pending: boolean;
  children: ReactNode;
}) {
  const { ref, handleRef } = useSortable({
    id: number,
    index,
    disabled: !movable || pending,
    transition: window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? null
      : { duration: 150 },
  });
  return (
    <li
      ref={movable ? ref : undefined}
      className="flex items-start gap-1 bg-popover py-3 wrap-anywhere"
    >
      {movable && (
        <Button
          ref={handleRef}
          variant="ghost"
          size="icon-sm"
          className="touch-none cursor-grab text-muted-foreground active:cursor-grabbing"
          aria-label={`Reorder PR #${number}`}
          disabled={pending}
        >
          <GripVerticalIcon />
        </Button>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-2">{children}</div>
    </li>
  );
}

export function WorkbenchPrStack({
  workspaceId,
  threadId,
  active,
  open,
  onOpenChange,
  triggerLabel,
  primaryPullRequest,
  finalFocus,
}: {
  workspaceId: string;
  threadId: string;
  active: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  triggerLabel: string | undefined;
  primaryPullRequest:
    { number: number; url: string; status: string | null } | undefined;
  finalFocus: () => HTMLElement | null;
}) {
  const [input, setInput] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dragVersion = useRef<number | undefined>(undefined);
  const client = useQueryClient();
  const stack =
    concord.useGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdPrStack(
      workspaceId,
      threadId,
      { query: { enabled: open, retry: false, refetchInterval: 15000 } },
    );
  const edit =
    concord.usePostApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdPrStack({
      mutation: {
        onSuccess: async (data, variables) => {
          await client.cancelQueries({ queryKey: stack.queryKey });
          client.setQueryData(stack.queryKey, (current) =>
            current && current.version > data.version ? current : data,
          );
          void client.invalidateQueries({
            queryKey:
              concord.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdQueryKey(
                workspaceId,
                threadId,
              ),
          });
          if (
            "numbers" in variables.data &&
            variables.data.numbers.includes(Number(input))
          )
            setInput("");
        },
        onError: () => void stack.refetch(),
      },
    });
  const data = stack.isError ? undefined : stack.data;
  const numbers = data?.items.map((item) => item.number) ?? [];
  function save(change: { numbers: number[] } | { guideNumber: number }) {
    if (data && !edit.isPending)
      edit.mutate({
        workspaceId,
        threadId,
        data: { version: data.version, ...change },
      });
  }
  function move(index: number, offset: number) {
    const reordered = [...numbers];
    const [number] = reordered.splice(index, 1);
    reordered.splice(index + offset, 0, number!);
    save({ numbers: reordered });
  }
  const duplicate = numbers.includes(Number(input));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {triggerLabel && (
        <DialogTrigger
          render={<Button ref={triggerRef} size="compact" variant="ghost" />}
        >
          <GitPullRequestIcon data-icon="inline-start" />
          {triggerLabel}
        </DialogTrigger>
      )}
      <DialogContent
        className="max-h-[85dvh] overflow-y-auto overscroll-contain sm:max-w-xl"
        finalFocus={() => finalFocus() ?? triggerRef.current}
      >
        <DialogHeader>
          <DialogTitle>Linked pull requests</DialogTitle>
          <DialogDescription>
            {data
              ? `Review ${data.repository} in order. Links only affect this thread.`
              : "Pull requests linked to this thread"}
          </DialogDescription>
        </DialogHeader>
        {stack.isPending && <p role="status">Loading pull requests…</p>}
        {stack.error && <p role="alert">{stack.error.message}</p>}
        {(data || stack.isError) &&
          primaryPullRequest &&
          !numbers.includes(primaryPullRequest.number) && (
            <p>
              Thread PR:{" "}
              <a
                href={browserForgeUrl(primaryPullRequest.url)}
                target="_blank"
                rel="noreferrer"
                className="text-primary hover:underline"
              >
                #{primaryPullRequest.number}
              </a>
              {primaryPullRequest.status && ` · ${primaryPullRequest.status}`}
            </p>
          )}
        {data && !numbers.length && !data.unavailable && (
          <p>No pull requests are linked for ordered review.</p>
        )}
        {data?.unavailable && (
          <p role="status">
            {data.unavailable}{" "}
            <a
              href={browserForgeUrl(data.pullRequestsUrl)}
              target="_blank"
              rel="noreferrer"
              className="text-primary underline"
            >
              Open on forge
            </a>
          </p>
        )}
        {data && active && !data.unavailable && (
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!duplicate && numbers.length < 12)
                save({ numbers: [...numbers, Number(input)] });
            }}
          >
            <Input
              aria-label="PR number"
              type="number"
              placeholder="PR number"
              required
              min={1}
              max={2147483647}
              value={input}
              onChange={(event) => setInput(event.target.value)}
            />
            <Button
              type="submit"
              disabled={edit.isPending || duplicate || numbers.length >= 12}
            >
              Link PR
            </Button>
          </form>
        )}
        {duplicate && <p role="status">This PR is already linked.</p>}
        {numbers.length >= 12 && (
          <p role="status">Unlink a PR before adding another.</p>
        )}
        {edit.error && (
          <p role="alert">
            {edit.error.message}{" "}
            {data && (
              <a
                href={browserForgeUrl(data.pullRequestsUrl)}
                target="_blank"
                rel="noreferrer"
                className="text-primary underline"
              >
                Open on forge
              </a>
            )}
          </p>
        )}
        <DragDropProvider
          onDragStart={() => {
            dragVersion.current = data?.version;
          }}
          onDragEnd={({ canceled, operation: { source } }) => {
            if (
              canceled ||
              !active ||
              !data ||
              data.version !== dragVersion.current ||
              !isSortable(source)
            )
              return;
            const { initialIndex, index } = source;
            if (index !== initialIndex && numbers[initialIndex] === source.id)
              move(initialIndex, index - initialIndex);
          }}
        >
          <ol className="min-w-0 divide-y" aria-live="polite">
            {data?.items.map(
              (
                { number, title, url, unavailable, guide, needsRecheck, stale },
                index,
              ) => (
                <StackItem
                  key={number}
                  number={number}
                  index={index}
                  movable={active && numbers.length > 1}
                  pending={edit.isPending}
                >
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground tabular-nums">
                      {index + 1}.
                    </span>
                    <a
                      className="grow font-medium text-primary hover:underline"
                      target="_blank"
                      rel="noreferrer"
                      href={browserForgeUrl(
                        primaryPullRequest?.number === number
                          ? primaryPullRequest.url
                          : url,
                      )}
                    >
                      #{number} {title ?? "Open on forge"}
                    </a>
                    {active && (
                      <>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Move PR #${number} up`}
                          disabled={edit.isPending || index === 0}
                          onClick={() => move(index, -1)}
                        >
                          <ArrowUpIcon />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Move PR #${number} down`}
                          disabled={
                            edit.isPending || index === numbers.length - 1
                          }
                          onClick={() => move(index, 1)}
                        >
                          <ArrowDownIcon />
                        </Button>
                      </>
                    )}
                  </div>
                  {primaryPullRequest?.number === number && (
                    <span className="text-xs text-muted-foreground">
                      Thread PR
                      {primaryPullRequest.status &&
                        ` · ${primaryPullRequest.status}`}
                    </span>
                  )}
                  {unavailable && <p role="status">{unavailable}</p>}
                  {guide && (
                    <div className="flex flex-col gap-2 border-s-2 ps-3 text-xs">
                      <div className="flex flex-wrap gap-2">
                        <strong>
                          {stale ? "Stale guide" : "Review guide"}
                        </strong>
                        <code>
                          {guide.base.slice(0, 8)}..{guide.head.slice(0, 8)}
                        </code>
                      </div>
                      {guide.files.map((file) => (
                        <div
                          key={file.path}
                          className="flex flex-wrap justify-between gap-1"
                        >
                          <code>{file.path}</code>
                          <span className="text-muted-foreground">
                            {file.reason}, {file.changes} lines changed
                          </span>
                        </div>
                      ))}
                      {guide.partial && (
                        <p>
                          Showing the first 10 priorities from up to 100 files.
                        </p>
                      )}
                    </div>
                  )}
                  {needsRecheck.map((f) => (
                    <p key={f.id}>Needs a Recheck: {f.title}</p>
                  ))}
                  {active && (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={edit.isPending || !!data.unavailable}
                        aria-label={`${guide ? "Refresh" : "Request"} guide for PR #${number}`}
                        onClick={() => save({ guideNumber: number })}
                      >
                        {guide ? "Refresh guide" : "Request guide"}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={edit.isPending}
                        aria-label={`Unlink PR #${number}`}
                        onClick={() =>
                          save({ numbers: numbers.filter((n) => n !== number) })
                        }
                      >
                        Unlink
                      </Button>
                    </div>
                  )}
                </StackItem>
              ),
            )}
          </ol>
        </DragDropProvider>
      </DialogContent>
    </Dialog>
  );
}
