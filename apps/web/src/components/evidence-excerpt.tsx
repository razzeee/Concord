import { diffWordsWithSpace } from "diff";

export function EvidenceExcerpt({
  text,
  compare,
}: {
  text: string;
  compare?: string | null | undefined;
}) {
  if (!compare || compare === text) return text;
  const parts = diffWordsWithSpace(compare, text, { maxEditLength: 100 });
  if (
    !parts ||
    !parts.some(
      (part) => !part.added && !part.removed && /\p{L}/u.test(part.value),
    )
  )
    return text;
  return parts.map((part, index) =>
    part.removed ? null : part.added ? (
      <mark className="bg-primary/15 font-semibold text-foreground" key={index}>
        {part.value}
      </mark>
    ) : (
      part.value
    ),
  );
}
