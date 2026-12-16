import {
  Link,
  useElementScrollRestoration,
  useNavigate,
} from "@tanstack/react-router";
import { ArrowLeftIcon, SearchIcon } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import * as concord from "@/api/generated/concord";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { formatExactTime } from "@/lib/time";
import { workbenchSearchQuerySchema } from "@concord/contracts";

const pageSize = 20;
const scrollId = "workbench-message-results";

function highlightMatches(text: string, query: string) {
  const terms = query
    .trim()
    .split(/\s+/)
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return text
    .split(new RegExp(`(${terms.join("|")})`, "iu"))
    .map((part, index) =>
      index % 2 ? (
        <mark
          key={index}
          className="rounded-sm bg-primary/15 font-medium text-foreground"
        >
          {part}
        </mark>
      ) : (
        part
      ),
    );
}

export function WorkbenchSearchView({
  workspaceId,
  workspaceSlug,
  q,
  offset,
}: {
  workspaceId: string;
  workspaceSlug: string;
  q: string;
  offset: number;
}) {
  const navigate = useNavigate();
  const params = { workspaceSlug };
  const results = concord.useGetApiWorkspacesWorkspaceIdWorkbenchSearch(
    workspaceId,
    { q, offset, limit: pageSize },
    {
      query: {
        enabled: Boolean(q),
        refetchInterval: 2500,
      },
    },
  );
  const data = results.isError || !q ? undefined : results.data;
  const resultsPane = useRef<HTMLDivElement>(null);
  const savedScroll = useElementScrollRestoration({ id: scrollId });
  const ready = Boolean(data);
  const savedY = savedScroll?.scrollY ?? 0;
  useLayoutEffect(() => {
    if (ready && resultsPane.current) resultsPane.current.scrollTop = savedY;
  }, [ready, savedY, q, offset]);

  function pageLink(nextOffset: number, label: string) {
    return (
      <Link
        to="/$workspaceSlug/workbench/search"
        params={params}
        search={{ q, offset: nextOffset }}
        className={buttonVariants({ variant: "outline", size: "sm" })}
      >
        {label}
      </Link>
    );
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <header className="border-b">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-4 sm:px-8 sm:py-6">
          <Link
            to="/$workspaceSlug/workbench"
            params={params}
            className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeftIcon className="size-4" aria-hidden="true" />
            Workbench
          </Link>
          <h1 className="text-xl font-semibold">Search messages</h1>
          <form
            role="search"
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const next = String(
                new FormData(event.currentTarget).get("query") ?? "",
              ).trim();
              if (next === q && offset === 0) {
                if (q) void results.refetch();
                return;
              }
              void navigate({
                to: "/$workspaceSlug/workbench/search",
                params,
                search: { q: next, offset: 0 },
              });
            }}
          >
            <Input
              key={q}
              autoFocus={!q}
              type="search"
              name="query"
              aria-label="Search messages"
              maxLength={
                workbenchSearchQuerySchema.shape.q.maxLength ?? undefined
              }
              defaultValue={q}
              placeholder="Words, phrases, or code identifiers"
            />
            <Button type="submit">
              <SearchIcon data-icon="inline-start" /> Search
            </Button>
          </form>
        </div>
      </header>
      <div
        ref={resultsPane}
        data-scroll-restoration-id={scrollId}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto w-full max-w-3xl px-4 py-4 sm:px-8">
          {results.isError && q ? (
            <Alert variant="destructive">
              <AlertTitle>Could not search messages</AlertTitle>
              <AlertDescription>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void results.refetch()}
                >
                  Retry
                </Button>
              </AlertDescription>
            </Alert>
          ) : !q ? (
            <p className="text-sm text-muted-foreground">
              Search the Workbench threads you can read in this workspace.
            </p>
          ) : !data ? (
            <p role="status" className="text-sm text-muted-foreground">
              Searching messages…
            </p>
          ) : (
            <>
              <div
                role="status"
                className="flex flex-col gap-1 text-sm text-muted-foreground"
              >
                {!data.complete ? (
                  <p>Older messages are still being indexed</p>
                ) : null}
                {data.total > 0 ? (
                  <p>
                    {data.total} {data.total === 1 ? "match" : "matches"}
                  </p>
                ) : data.complete ? (
                  <p>No matching messages.</p>
                ) : (
                  <p>No matches in the messages indexed so far.</p>
                )}
              </div>
              <ul className="mt-2 divide-y">
                {data.items.map((item) => (
                  <li key={`${item.thread.id}:${item.entryId}`}>
                    <Link
                      to="/$workspaceSlug/workbench/$threadNumber"
                      params={{
                        ...params,
                        threadNumber: String(item.thread.number),
                      }}
                      search={{ message: item.linkId }}
                      preload={false}
                      className="-mx-2 block rounded-md px-2 py-4 hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-sm font-semibold wrap-anywhere">
                          {item.thread.title}
                        </span>
                        {item.thread.status === "settled" ? (
                          <Badge variant="outline">Settled</Badge>
                        ) : null}
                        {item.thread.scheduled ? (
                          <Badge variant="outline">Schedule</Badge>
                        ) : null}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                        <span>{item.speaker}</span>
                        <time dateTime={item.timestamp}>
                          {formatExactTime(item.timestamp)}
                        </time>
                      </div>
                      {item.prompt ? (
                        <dl className="mt-2 grid gap-1 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
                          <dt className="text-xs font-medium text-muted-foreground">
                            Question
                          </dt>
                          <dd>{highlightMatches(item.prompt, q)}</dd>
                          <dt className="text-xs font-medium text-muted-foreground">
                            Answer
                          </dt>
                          <dd>{highlightMatches(item.passage, q)}</dd>
                        </dl>
                      ) : (
                        <p className="mt-2 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
                          {highlightMatches(item.passage, q)}
                        </p>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
              {offset > 0 || data.total > offset + pageSize ? (
                <nav
                  aria-label="Search result pages"
                  className="mt-4 flex gap-2"
                >
                  {offset > 0
                    ? pageLink(Math.max(offset - pageSize, 0), "Previous page")
                    : null}
                  {data.total > offset + pageSize
                    ? pageLink(offset + pageSize, "Next page")
                    : null}
                </nav>
              ) : null}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
