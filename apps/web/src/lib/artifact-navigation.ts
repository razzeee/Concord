import {
  artifactTypeSchema,
  artifactStatusSchema,
  capabilitySchema,
  type ArtifactStatus,
} from "@concord/contracts";
import { productSearch, type StoryOrder } from "@/story-order";

function normalizedSearchValues(value: unknown) {
  const values = Array.isArray(value)
    ? value
    : value === undefined
      ? []
      : [value];
  return [
    ...new Set(
      values
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ].sort();
}

function normalizedEnumValues<T extends string>(
  value: unknown,
  available: readonly T[],
) {
  return normalizedSearchValues(value).filter((item): item is T =>
    available.includes(item as T),
  );
}

export function documentFilters(search: Record<string, unknown> = {}) {
  return {
    ...(search.tab === "drafts" || search.tab === "reviews"
      ? { tab: search.tab }
      : {}),
    q: normalizedSearchValues(search.q)[0] ?? "",
    type: normalizedEnumValues(search.type, artifactTypeSchema.options),
    status: normalizedEnumValues(search.status, artifactStatusSchema.options),
    owner: normalizedSearchValues(search.owner),
    capability: normalizedEnumValues(
      search.capability,
      capabilitySchema.options,
    ),
  };
}

export function documentQuery({
  tab: _tab,
  q,
  ...filters
}: ReturnType<typeof documentFilters>) {
  return { ...filters, ...(q && { q }) };
}

export function documentNavigation(search: Record<string, unknown>) {
  const value = search.documents;
  return value && typeof value === "object" && "q" in value
    ? { documents: documentFilters({ ...value }) }
    : {};
}

export type ProductNavigationContext = {
  documents?: ReturnType<typeof documentFilters>;
  sort?: StoryOrder;
  product?: true;
  q?: string;
  owner?: string;
  status?: ArtifactStatus;
  feature?: string;
  tab?: "drafts" | "reviews";
};

export function artifactNavigationSearch(
  revision?: string,
  context: ProductNavigationContext = {},
) {
  return { ...context, ...(revision ? { rev: revision } : {}) };
}

export function productNavigation(search: Record<string, unknown>) {
  return {
    ...productSearch(search),
    ...documentNavigation(search),
    ...(search.product === true ? { product: true as const } : {}),
  };
}

export function restoreStorySearch(previous: Record<string, unknown>) {
  return { ...productNavigation(previous), restore: true as const };
}

export function restoreEditSearch(
  story: boolean,
  documents?: ProductNavigationContext["documents"],
) {
  return story
    ? restoreStorySearch
    : (previous: Record<string, unknown>) => ({
        ...(documents ? { documents } : documentNavigation(previous)),
        restore: true as const,
      });
}
