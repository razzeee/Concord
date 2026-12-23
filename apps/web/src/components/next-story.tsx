import { Link } from "@tanstack/react-router";
import { ChevronDownIcon, GitCommitHorizontalIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { projectStoryMarkdown } from "@werkli/context/story";
import type { ArtifactCollection } from "@werkli/contracts";
import { useGetApiWorkspacesWorkspaceIdArtifacts } from "@/api/generated/werkli";
import { MarkdownPreview } from "@/components/markdown-editor";
import { SourcesRequiredEmpty } from "@/components/sources-required-empty";
import { deliveryLabels } from "@/components/story-board";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { NativeSelectOption } from "@/components/ui/native-select";
import { isNotIndexedError } from "@/lib/api-client";
import { artifactNavigationSearch } from "@/lib/artifact-navigation";
import { ErrorAlert, ListSkeleton } from "@/lib/page-primitives";
import {
  retiredStory,
  storyGuidance,
  type StoryWork,
} from "@/lib/story-guidance";
import { storyImplementation } from "@/lib/story-implementation";
import { useStoryWork } from "@/lib/story-pull-requests";
import { orderStories, type productSearch, storyTitle } from "@/story-order";

type Story = ArtifactCollection["artifacts"][number];
type Props = {
  viewer: string | null | undefined;
  workspaceId: string;
  workspaceSlug: string;
  filters: ReturnType<typeof productSearch>;
  onGoalChange: (goal: string) => void;
};

function Disclosure({
  title,
  children,
}: {
  title: string;
  children: () => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="group/disclosure min-w-0"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded py-1.5 font-medium text-primary focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDownIcon
          aria-hidden
          className="size-4 group-open/disclosure:rotate-180 motion-safe:transition-transform"
        />
      </summary>
      {open && <div className="mt-2 max-w-prose">{children()}</div>}
    </details>
  );
}

function Branch({ children }: { children: ReactNode }) {
  return (
    <li className="group/branch relative ps-10 pt-3">
      <svg
        aria-hidden
        className="absolute start-0 top-0 text-primary rtl:-scale-x-100"
        width="36"
        height="32"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <path d="M7 0v9q0 13 13 13h7" opacity=".55" />
        <circle cx="29" cy="22" r="4" />
      </svg>
      <span
        aria-hidden
        className="absolute inset-y-0 start-1.5 w-0.5 bg-primary/55 group-last/branch:hidden"
      />
      {children}
    </li>
  );
}

export function NextStory(props: Props) {
  const query = useGetApiWorkspacesWorkspaceIdArtifacts(
    props.workspaceId,
    { type: "story", capability: "product", storyWork: "true" },
    { query: { refetchInterval: 5000 } },
  );
  if (query.isPending)
    return <ListSkeleton label="Loading story dependencies" />;
  if (query.isError) {
    if (isNotIndexedError(query.error))
      return (
        <SourcesRequiredEmpty
          title="Story index unavailable"
          description="Connect and sync a context repository to compare published stories."
        />
      );
    return (
      <ErrorAlert
        title="Could not load story dependencies"
        message={query.error.message}
        onRetry={() => void query.refetch()}
      />
    );
  }
  const { artifacts, indexedRevision, indexStatus, sourceStatus } = query.data;
  const stories = orderStories(
    artifacts.filter(
      (story) =>
        story.authoritative &&
        story.type === "story" &&
        story.id &&
        (story.status === "proposed" ||
          story.status === "active" ||
          story.status === "approved"),
    ),
    "az",
  );
  const goal = stories.find((story) => story.id === props.filters.goal);
  return (
    <section
      aria-label="Story guidance"
      className="@container flex min-w-0 flex-col gap-7 text-sm wrap-anywhere"
    >
      {indexStatus !== "current" || sourceStatus !== "current" ? (
        <p role="alert" className="text-warning">
          These stories may be out of date. Check the context repository in
          Sources before starting work.
        </p>
      ) : !stories.length ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>No stories to compare</EmptyTitle>
            <EmptyDescription>
              Publish a proposed, active or approved story to get a suggestion.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <label className="relative flex min-h-8 w-fit max-w-full items-baseline gap-2 rounded-md py-1.5 text-muted-foreground has-focus-visible:outline-2 has-focus-visible:outline-offset-4 has-focus-visible:outline-ring">
            <span className="shrink-0">Goal</span>
            <span
              aria-hidden
              className="flex min-w-0 items-center gap-1.5 font-semibold text-primary"
            >
              {goal
                ? storyTitle(goal)
                : props.filters.goal
                  ? "Unavailable story"
                  : "All published stories"}
              <ChevronDownIcon className="size-4 shrink-0" />
            </span>
            <select
              aria-label="Goal"
              className="absolute inset-0 size-full cursor-pointer opacity-0"
              value={props.filters.goal ?? ""}
              onChange={(event) => props.onGoalChange(event.target.value)}
            >
              <NativeSelectOption value="">
                All published stories
              </NativeSelectOption>
              {props.filters.goal && !goal && (
                <NativeSelectOption value={props.filters.goal} disabled>
                  Unavailable story
                </NativeSelectOption>
              )}
              {stories.map((story) => (
                <NativeSelectOption key={story.path} value={story.id!}>
                  {storyTitle(story)}
                </NativeSelectOption>
              ))}
            </select>
          </label>
          {props.filters.goal && !goal ? (
            <p role="status">
              This goal is no longer available. Choose another story.
            </p>
          ) : (
            <StoryChoices
              key={`${indexedRevision}:${props.filters.goal ?? ""}`}
              workspaceId={props.workspaceId}
              viewer={props.viewer}
              stories={stories}
              artifacts={artifacts}
              goal={goal}
              revision={indexedRevision}
              workspaceSlug={props.workspaceSlug}
              filters={props.filters}
            />
          )}
        </>
      )}
    </section>
  );
}

function StoryChoices({
  viewer,
  workspaceId,
  artifacts,
  stories,
  goal,
  revision,
  workspaceSlug,
  filters,
}: Pick<Props, "workspaceId" | "workspaceSlug" | "filters" | "viewer"> & {
  stories: Story[];
  artifacts: Story[];
  goal: Story | undefined;
  revision: string;
}) {
  const [selected, setSelected] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const referenced = new Set(
    stories.flatMap((story) =>
      story.relationships
        .filter((link) => link.type === "depends-on")
        .map((link) => link.resolvedTargetArtifactId),
    ),
  );
  const retired = artifacts.filter(
    (story) =>
      story.type === "story" &&
      retiredStory(story.status) &&
      story.authoritative &&
      referenced.has(story.artifactId),
  );
  const tracked = [...stories, ...retired];
  const { storyThreadQueries, prsByPath } = useStoryWork(
    workspaceId,
    tracked,
    revision,
    true,
  );
  const evidence = new Map<
    string,
    NonNullable<ReturnType<typeof storyImplementation>>
  >();
  const states = new Map<string, StoryWork>();
  let incomplete = false;
  for (const [index, story] of tracked.entries()) {
    const threads = storyThreadQueries[index]!;
    const prs = prsByPath.get(story.path)!;
    if (threads.isPending || prs.pending)
      return <ListSkeleton label="Checking Workbench and pull requests" />;
    const partial =
      threads.isError ||
      prs.hasUnavailableSource ||
      threads.data?.length === 30;
    incomplete ||= partial || !prs.hasAvailableSource;
    const result = storyImplementation(
      story,
      revision,
      threads.data ?? [],
      prs.pullRequests,
      partial || !!story.implementationUnavailable,
    );
    if (result) {
      evidence.set(story.artifactId, result);
      states.set(story.artifactId, result.state);
    } else if (
      partial ||
      story.implementationUnavailable ||
      index >= stories.length
    ) {
      states.set(story.artifactId, "verify");
    }
    if (confirmed.includes(story.artifactId) && result?.state !== "active")
      states.set(story.artifactId, "confirmed");
  }
  const {
    work,
    candidates,
    completed,
    remaining,
    ordered,
    dependents,
    checks,
    satisfied,
    inProgress,
  } = storyGuidance(tracked, goal, states, viewer);
  const [first, second] = candidates;
  const choice = candidates.find((item) => item.story.id === selected) ?? first;
  const done = choice && completed.get(choice.story);
  const otherWork = [...inProgress, ...satisfied].filter(
    (story) => !done?.has(story),
  );
  const shortlist = candidates.filter(
    (item, index) => index < 4 || item === choice,
  );
  const body = choice && projectStoryMarkdown(choice.story.markdown);
  const tied =
    first &&
    second &&
    first.story.priority?.position === second.story.priority?.position &&
    first.checks.length === second.checks.length &&
    first.following.length === second.following.length;
  function destination(story: Story) {
    return {
      to: "/$workspaceSlug/artifacts/$" as const,
      params: { workspaceSlug, _splat: story.path },
      search: artifactNavigationSearch(revision, { ...filters, product: true }),
    };
  }
  function link(story: Story) {
    return (
      <Link
        {...destination(story)}
        className="rounded-sm font-medium underline-offset-4 hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
      >
        {storyTitle(story)}
      </Link>
    );
  }
  function workLink(story: Story) {
    const result = evidence.get(story.artifactId);
    if (!result) return null;
    const className = "text-primary underline-offset-4 hover:underline";
    if ("thread" in result)
      return (
        <Link
          to="/$workspaceSlug/workbench/$threadNumber"
          params={{ workspaceSlug, threadNumber: String(result.thread) }}
          state={{ storyFilters: filters }}
          className={className}
        >
          {result.label}
        </Link>
      );
    if (/^https?:\/\//i.test(result.url))
      return (
        <a href={result.url} className={className}>
          {result.label}
        </a>
      );
    return result.label;
  }
  function confirm(story: Story) {
    return (
      <Button
        variant="link"
        size="sm"
        onClick={() => setConfirmed([...confirmed, story.artifactId])}
      >
        Count as delivered for this view
      </Button>
    );
  }
  function workRow(story: Story) {
    const state = work.get(story.artifactId);
    return (
      <li
        key={story.path}
        className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1"
      >
        {link(story)}
        <span className="flex flex-wrap items-center gap-2 text-muted-foreground">
          {state === "assigned" &&
            `Assigned to ${story.delivery?.assignees.join(", ")}`}
          {state === "verify" && "Check delivery status"}
          {story.delivery &&
            (state === "active" || state === "done") &&
            story.delivery.status !== "not-started" &&
            deliveryLabels[story.delivery.status]}
          {workLink(story)}
          {state === "verify" && confirm(story)}
          {state === "confirmed" && (
            <>
              Counted as delivered
              <Button
                variant="link"
                size="sm"
                aria-label={`Undo delivery for ${storyTitle(story)}`}
                onClick={() =>
                  setConfirmed(
                    confirmed.filter((id) => id !== story.artifactId),
                  )
                }
              >
                Undo
              </Button>
            </>
          )}
        </span>
      </li>
    );
  }
  return (
    <>
      {incomplete && (
        <p role="status" className="text-muted-foreground">
          Some implementation history is unavailable. Check for existing work
          before starting.
        </p>
      )}
      {remaining.size > 0 && (
        <div role="alert">
          <h3 className="font-semibold text-warning">
            Some dependencies form a loop
          </h3>
          <p>Check the links before scheduling these stories:</p>
          <ul className="list-disc ps-5">
            {[...remaining.keys()].map((story) => (
              <li key={story.path}>{link(story)}</li>
            ))}
          </ul>
        </div>
      )}
      {!choice && !remaining.size && (
        <h2 className="text-xl font-semibold">
          {inProgress.size
            ? "Check existing work before starting"
            : goal
              ? "This goal already has an implementation"
              : "No new work to start"}
        </h2>
      )}
      {choice && body && (
        <div className="grid items-start gap-8 @3xl:has-[fieldset]:grid-cols-[minmax(0,1fr)_minmax(14rem,30%)] @3xl:gap-12">
          <article
            key={choice.story.path}
            className="flex min-w-0 flex-col gap-5 motion-safe:animate-in motion-safe:fade-in"
          >
            <div className="flex flex-col gap-3">
              <h2
                aria-live="polite"
                className="max-w-[30ch] text-2xl leading-[1.13] font-semibold tracking-tight text-balance @xl:text-display"
              >
                <Link
                  {...destination(choice.story)}
                  className="rounded-sm hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {storyTitle(choice.story)}
                </Link>
              </h2>
              {body.description && (
                <MarkdownPreview
                  className="max-w-prose text-base leading-relaxed text-muted-foreground"
                  markdown={body.description}
                />
              )}
              <div className="flex flex-wrap items-start gap-x-5 gap-y-2 pt-1">
                <Link
                  {...destination(choice.story)}
                  className={buttonVariants()}
                >
                  Open story
                </Link>
                {body.acceptanceCriteria && (
                  <Disclosure title="Acceptance criteria">
                    {() => (
                      <MarkdownPreview markdown={body.acceptanceCriteria} />
                    )}
                  </Disclosure>
                )}
              </div>
            </div>
            {done && (
              <div>
                <h3 className="mb-2 font-semibold">Completed prerequisites</h3>
                <ul className="grid gap-2">{Array.from(done, workRow)}</ul>
              </div>
            )}
            {(choice.following.length > 0 || !done) && (
              <div className="pt-1">
                {choice.following.length ? (
                  <>
                    <p className="flex items-center gap-2 text-muted-foreground">
                      <span
                        aria-hidden
                        className="size-3.5 rounded-full bg-primary"
                      />
                      {choice.following.length === 1
                        ? "One story depends on this"
                        : `${choice.following.length} stories depend on this`}
                    </p>
                    <ul>
                      {choice.following.map((story) => (
                        <Branch key={story.path}>{link(story)}</Branch>
                      ))}
                    </ul>
                  </>
                ) : (
                  <p>No other story in this list has to come first.</p>
                )}
              </div>
            )}
            <p className="max-w-prose leading-relaxed text-muted-foreground">
              {choice.checks.length
                ? `Verify dependencies outside this list: ${choice.checks.join(", ")}.`
                : body.acceptanceCriteria
                  ? "Check whether this release already meets the acceptance criteria."
                  : "Define acceptance criteria before starting work."}
              {choice === first &&
                tied &&
                " Equally ranked stories appear in title order."}
            </p>
            <div className="flex flex-wrap items-center gap-x-1 text-muted-foreground">
              Already implemented? {confirm(choice.story)}
            </div>
            <Disclosure title="Dependencies">
              {() => (
                <ul className="flex flex-col gap-4">
                  {ordered.map((story) => (
                    <li key={story.path}>
                      {link(story)}
                      {Array.from(completed.get(story) ?? [], (prior) => (
                        <p key={prior.path} className="text-muted-foreground">
                          After {link(prior)} (completed)
                        </p>
                      ))}
                      {!dependents.has(story) &&
                        !completed.has(story) &&
                        !checks.get(story)?.length &&
                        ordered.length === 1 && (
                          <p className="text-muted-foreground">
                            No dependencies listed.
                          </p>
                        )}
                      <ul>
                        {Array.from(dependents.get(story) ?? [], (next) => (
                          <Branch key={next.path}>
                            <span className="text-muted-foreground">
                              Before{" "}
                            </span>
                            {link(next)}
                          </Branch>
                        ))}
                      </ul>
                      {checks.get(story)?.map((target, index) => (
                        <p key={index} className="text-muted-foreground">
                          Verify: {target}
                        </p>
                      ))}
                    </li>
                  ))}
                </ul>
              )}
            </Disclosure>
          </article>
          {candidates.length > 1 && (
            <fieldset className="flex min-w-0 flex-col gap-1">
              <legend className="mb-3 text-base font-semibold">
                Starting points
              </legend>
              {(expanded ? candidates : shortlist).map((item) => (
                <label
                  key={item.story.path}
                  className="flex cursor-pointer items-start gap-2.5 rounded-lg px-3 py-3 hover:bg-secondary has-checked:bg-accent has-focus-visible:outline-2 has-focus-visible:outline-ring"
                >
                  <input
                    type="radio"
                    name="starting-story"
                    checked={choice === item}
                    onChange={() => setSelected(item.story.id!)}
                    className="mt-1 size-3.5 shrink-0 accent-primary"
                  />
                  <span className="flex flex-col gap-1">
                    <span className="font-medium">
                      {storyTitle(item.story)}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {item === first && !item.checks.length
                        ? "Suggested next story"
                        : item.following.length
                          ? `${item.following.length} dependent ${item.following.length === 1 ? "story" : "stories"}`
                          : "No dependent stories"}
                      {item.checks.length > 0 &&
                        `, ${item.checks.length} to verify`}
                    </span>
                  </span>
                </label>
              ))}
              {candidates.length > shortlist.length && (
                <Button
                  variant="link"
                  className="self-start"
                  onClick={() => setExpanded(!expanded)}
                  aria-expanded={expanded}
                >
                  {expanded ? "Show fewer" : `Show all ${candidates.length}`}
                </Button>
              )}
              <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                We show unassigned stories and stories assigned to you. Fewer
                outside dependencies come first, then shared Priority.
              </p>
            </fieldset>
          )}
        </div>
      )}
      {otherWork.length > 0 && (
        <section className="grid gap-3">
          <h3 className="text-base font-semibold">Existing work</h3>
          <ul className="grid gap-3">{otherWork.map(workRow)}</ul>
          {inProgress.size > 0 && (
            <p className="text-muted-foreground">
              Stories waiting on this work stay off the shortlist.
            </p>
          )}
        </section>
      )}
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <GitCommitHorizontalIcon className="size-4 shrink-0" aria-hidden />{" "}
        Dependencies at {revision.slice(0, 8)}. Merges count toward
        prerequisites. Check the release before assuming a story shipped.
      </p>
    </>
  );
}
