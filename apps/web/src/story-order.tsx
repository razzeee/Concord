import {
  artifactSearchFiltersSchema,
  artifactStatusSchema,
  storyDeliverySchema,
  type ArtifactCollection,
  type ContextDraft,
} from "@werkli/contracts";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
const orders = {
  updated: "Recently updated",
  newest: "Newest first",
  oldest: "Oldest first",
  az: "Title A to Z",
  za: "Title Z to A",
  priority: "Priority",
};

export function storyOrder(value: unknown) {
  return typeof value === "string" && Object.hasOwn(orders, value)
    ? (value as keyof typeof orders)
    : undefined;
}

export function storyFilters(search: Record<string, unknown>) {
  const q = typeof search.q === "string" ? search.q.trim().slice(0, 200) : "";
  const owner =
    typeof search.owner === "string" ? search.owner.trim().slice(0, 200) : "";
  const status = artifactStatusSchema.safeParse(search.status).data;
  const feature = artifactSearchFiltersSchema.shape.feature.safeParse(
    search.feature,
  ).data;
  return {
    ...(q ? { q } : {}),
    ...(owner ? { owner } : {}),
    ...(status ? { status } : {}),
    ...(feature ? { feature } : {}),
  };
}
export function productSearch(search: Record<string, unknown>) {
  const sort = storyOrder(search.sort);
  const delivery = storyDeliverySchema.shape.status.safeParse(
    search.delivery,
  ).data;
  const assignee =
    typeof search.assignee === "string" ? search.assignee.trim() : "";
  return {
    ...storyFilters(search),
    ...(delivery && { delivery }),
    ...(assignee && { assignee }),
    ...(search.showDelivered === true && { showDelivered: true as const }),
    ...(sort && { sort }),
    ...(search.tab === "reviews" || search.tab === "next"
      ? { tab: search.tab as "reviews" | "next" }
      : {}),
    ...(search.tab === "next" && typeof search.goal === "string" && search.goal
      ? { goal: search.goal }
      : {}),
  };
}

export type StoryOrder = keyof typeof orders;
type Order = StoryOrder | "relevance";
type Story = ArtifactCollection["artifacts"][number] | ContextDraft;
const titles = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

export function storyTitle(item: Story) {
  return "artifact" in item
    ? item.artifact.title.trim() || "Untitled story"
    : item.title?.trim() || item.id || item.path;
}

export function orderStories<T extends Story>(stories: T[], order: Order) {
  if (order === "relevance") return stories;
  if (order === "priority") {
    const column = (item: Story) =>
      "artifact" in item || !item.delivery
        ? 4
        : storyDeliverySchema.shape.status.options.indexOf(
            item.delivery.status,
          );
    const position = (item: Story) =>
      "artifact" in item ? Infinity : (item.priority?.position ?? Infinity);
    return stories.toSorted(
      (a, b) =>
        column(a) - column(b) ||
        position(a) - position(b) ||
        titles.compare(storyTitle(a), storyTitle(b)),
    );
  }
  const date = order === "updated" ? "updatedAt" : "createdAt";
  const time = (item: Story) =>
    ("artifact" in item ? item : item.storyDates)?.[date];
  return stories.toSorted((a, b) => {
    if (order !== "az" && order !== "za") {
      const left = time(a);
      const right = time(b);
      if (left && !right) return -1;
      if (right && !left) return 1;
      if (left && right && left !== right) {
        return (
          (Date.parse(left) - Date.parse(right)) * (order === "oldest" ? 1 : -1)
        );
      }
    }
    return (
      titles.compare(storyTitle(a), storyTitle(b)) *
        (order === "za" ? -1 : 1) || a.path.localeCompare(b.path)
    );
  });
}

export function StoryOrderSelect({
  order,
  search,
  hasDates,
  onChange,
}: {
  order: Order;
  search: boolean;
  hasDates: boolean;
  onChange: (value: ReturnType<typeof storyOrder>) => void;
}) {
  return (
    <NativeSelect
      aria-label="Sort stories"
      value={order}
      onChange={(event) => onChange(storyOrder(event.target.value))}
    >
      {search && (
        <NativeSelectOption value="relevance">Relevance</NativeSelectOption>
      )}
      {Object.entries(orders).map(([key, label]) => (
        <NativeSelectOption
          key={key}
          value={key}
          disabled={!hasDates && ["updated", "oldest", "newest"].includes(key)}
        >
          {label}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}
