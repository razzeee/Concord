import type { FileDiffMetadata } from "@pierre/diffs";
import { diffArrays } from "diff";

type HunkContent = FileDiffMetadata["hunks"][number]["hunkContent"][number];

function withoutWhitespace(line: string) {
  return line.replace(/\s/g, "");
}

export function ignoreDiffWhitespace(file: FileDiffMetadata): FileDiffMetadata {
  let unifiedStart = 0;
  let splitStart = 0;
  const hunks = file.hunks.map((hunk) => {
    const hunkContent = hunk.hunkContent.flatMap((block, index) => {
      if (
        block.type === "context" ||
        !block.additions ||
        !block.deletions ||
        (index === hunk.hunkContent.length - 1 &&
          hunk.noEOFCRAdditions !== hunk.noEOFCRDeletions)
      )
        return [block];

      let additionLineIndex = block.additionLineIndex;
      let deletionLineIndex = block.deletionLineIndex;
      const changes = diffArrays(
        file.deletionLines
          .slice(deletionLineIndex, deletionLineIndex + block.deletions)
          .map(withoutWhitespace),
        file.additionLines
          .slice(additionLineIndex, additionLineIndex + block.additions)
          .map(withoutWhitespace),
        { maxEditLength: 256 },
      );
      if (!changes) return [block];

      const content: HunkContent[] = [];
      for (const change of changes) {
        if (change.added || change.removed) {
          const previous = content.at(-1);
          const segment =
            previous?.type === "change"
              ? previous
              : {
                  type: "change" as const,
                  additions: 0,
                  deletions: 0,
                  additionLineIndex,
                  deletionLineIndex,
                };
          if (segment !== previous) content.push(segment);
          if (change.added) segment.additions += change.count;
          if (change.removed) segment.deletions += change.count;
        } else {
          content.push({
            type: "context",
            lines: change.count,
            additionLineIndex,
            deletionLineIndex,
          });
        }
        if (!change.removed) additionLineIndex += change.count;
        if (!change.added) deletionLineIndex += change.count;
      }
      return content;
    });

    let splitLineCount = 0;
    let unifiedLineCount = 0;
    let additionLines = 0;
    let deletionLines = 0;
    for (const block of hunkContent) {
      if (block.type === "context") {
        splitLineCount += block.lines;
        unifiedLineCount += block.lines;
      } else {
        splitLineCount += Math.max(block.additions, block.deletions);
        unifiedLineCount += block.additions + block.deletions;
        additionLines += block.additions;
        deletionLines += block.deletions;
      }
    }
    const updated = {
      ...hunk,
      hunkContent,
      additionLines,
      deletionLines,
      splitLineStart: splitStart + hunk.collapsedBefore,
      splitLineCount,
      unifiedLineStart: unifiedStart + hunk.collapsedBefore,
      unifiedLineCount,
    };
    splitStart = updated.splitLineStart + splitLineCount;
    unifiedStart = updated.unifiedLineStart + unifiedLineCount;
    return updated;
  });
  return {
    ...file,
    hunks,
    splitLineCount: splitStart,
    unifiedLineCount: unifiedStart,
  };
}
