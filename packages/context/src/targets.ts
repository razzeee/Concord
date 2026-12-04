/** Canonical reference resolution shared by snapshot validation and browser forms. */
export function createContextTargetResolver(
  artifacts: readonly {
    path: string;
    id: string | null;
    title: string | null;
  }[],
) {
  const paths = new Set(artifacts.map((artifact) => artifact.path));
  const ids = new Map<string, string[]>();
  for (const artifact of artifacts) {
    if (artifact.id)
      ids.set(artifact.id, [...(ids.get(artifact.id) ?? []), artifact.path]);
  }
  return (sourcePath: string, target: string): string | null => {
    if (target.startsWith("#") || target.startsWith("^")) return sourcePath;
    const lookup = target.split(/[#^]/, 1)[0] ?? target;
    const idMatches = ids.get(lookup);
    if (idMatches?.length === 1) return idMatches[0]!;
    const path = localTarget(sourcePath, lookup);
    if (path && paths.has(path)) return path;
    const matches = artifacts.filter(
      (artifact) =>
        artifact.path.split("/").at(-1)?.replace(/\.md$/, "") === lookup ||
        artifact.title === lookup,
    );
    return matches.length === 1 ? matches[0]!.path : null;
  };
}

function localTarget(sourcePath: string, target: string) {
  if (!target || /^[a-z][a-z\d+.-]*:/i.test(target) || target.startsWith("//"))
    return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    return null;
  }
  const joined = decoded.startsWith("/")
    ? decoded.slice(1)
    : sourcePath.slice(0, sourcePath.lastIndexOf("/") + 1) + decoded;
  const absolute = joined.startsWith("/");
  const parts: string[] = [];
  for (const part of joined.split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." && parts.length && parts.at(-1) !== "..") parts.pop();
    else if (part === ".." && absolute && !parts.length) continue;
    else parts.push(part);
  }
  const path = (absolute ? "/" : "") + parts.join("/") || ".";
  const normalized = path + (joined.endsWith("/") && path !== "/" ? "/" : "");
  return normalized.endsWith(".md") ? normalized : `${normalized}.md`;
}
