import {
  artifactTypeSchema,
  artifactStatusSchema,
  capabilitySchema,
} from "@concord/contracts";
import { productSearch } from "@/story-order";
import type { gapSearch } from "@/pages/gaps-page";

export type GapReturn = ReturnType<typeof gapSearch> & {
  scroll?: number | undefined;
};

export function gapDetail(workspaceSlug: string, gapId: string) {
  return {
    to: "/$workspaceSlug/gaps/$gapId" as const,
    params: { workspaceSlug, gapId },
  };
}

export function gapDestination(
  workspaceSlug: string,
  { gap, scroll, ...search }: GapReturn,
) {
  if (!gap) return;
  return {
    ...gapDetail(workspaceSlug, gap),
    search,
    state: { gapListScroll: scroll },
  };
}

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

export type ProductNavigationContext = ReturnType<typeof productNavigation>;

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

export function authoringOrigin(
  context: ProductNavigationContext,
  story: boolean,
) {
  return !context.documents && (story || context.product)
    ? "product"
    : "artifacts";
}

export function restoreEditSearch(
  documents?: ProductNavigationContext["documents"],
  product = false,
) {
  return (previous: Record<string, unknown>) => ({
    ...(documents ? { documents } : productNavigation(previous)),
    ...(product && { product: true as const }),
    restore: true as const,
  });
}
