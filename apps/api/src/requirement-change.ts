/** Compare recorded wording without inferring intent from a related artifact. */
export function explainRequirementChange(before: string, after: string) {
  const oldLines = before.trim().split("\n");
  const newLines = after.trim().split("\n");
  let start = 0;
  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start] === newLines[start]
  )
    start++;
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (
    oldEnd > start &&
    newEnd > start &&
    oldLines[oldEnd - 1] === newLines[newEnd - 1]
  ) {
    oldEnd--;
    newEnd--;
  }
  const beforeExcerpt = oldLines.slice(start, oldEnd).join("\n");
  const afterExcerpt = newLines.slice(start, newEnd).join("\n");
  const evidence = { beforeExcerpt, afterExcerpt };
  if (!beforeExcerpt && !afterExcerpt)
    return { ...evidence, explanation: "No requirement wording changed." };
  if (!beforeExcerpt)
    return {
      ...evidence,
      explanation: "The after revision adds the cited passage.",
    };
  if (!afterExcerpt)
    return {
      ...evidence,
      explanation: "The after revision removes the cited passage.",
    };

  // Interpret simple, affirmative limit statements. For conditional or
  // multi-clause requirements preserve the passages for human interpretation.
  const limit =
    /^(?:the )?limit is ([$€£]?\d+(?:\.\d+)?) (per [a-z]+|across all [a-z]+(?: (?:on|for|in) (?:one|each) [a-z]+)?)\.?$/i;
  const oldLimit = limit.exec(before.trim());
  const newLimit = limit.exec(after.trim());
  if (oldLimit && newLimit) {
    const describe = (match: RegExpExecArray) =>
      /^per /i.test(match[2]!)
        ? `separately ${match[2]}`
        : `to the cumulative total ${match[2]}`;
    const explanation =
      oldLimit[1] === newLimit[1]
        ? `The ${newLimit[1]} limit now applies ${describe(newLimit)}. Previously it applied ${describe(oldLimit)}.`
        : `The limit changed from ${oldLimit[1]} ${oldLimit[2]} to ${newLimit[1]} ${newLimit[2]}.`;
    return { ...evidence, explanation };
  }
  return {
    ...evidence,
    explanation:
      "The after revision replaces the cited wording. Its behavioral effect needs human interpretation.",
  };
}
