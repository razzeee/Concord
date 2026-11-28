import { useMemo, useState, useSyncExternalStore } from "react";
import { parsePatchFiles } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { Button } from "@/components/ui/button";
import { CodeBlockCopyButton } from "@/components/ui/code-block";

function subscribeTheme(update: () => void) {
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}

export default function UnifiedDiffViewer({ diff, selectedFile, split = false }: { diff: string; selectedFile?: string | null; split?: boolean }) {
  const files = useMemo(() => {
    try { return parsePatchFiles(diff).flatMap(patch => patch.files); }
    catch { return []; }
  }, [diff]);
  const dark = useSyncExternalStore(subscribeTheme, () => document.documentElement.classList.contains("dark"));
  const [wrap, setWrap] = useState(false);
  const visible = selectedFile ? files.filter(file => file.name === selectedFile || file.prevName === selectedFile) : files;
  if (!visible.length) return <pre className="overflow-auto whitespace-pre-wrap text-xs">{diff || "No byte changes."}</pre>;
  return <div className="grid min-w-0 gap-2">
    <div className="flex justify-end gap-2">
      <Button size="sm" variant="ghost" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>Wrap lines</Button>
      <CodeBlockCopyButton value={diff} aria-label="Copy patch" />
    </div>
    {visible.map(file => <FileDiff key={file.name} fileDiff={file} options={{
      diffStyle: split ? "split" : "unified", lineDiffType: "word", diffIndicators: "classic",
      themeType: dark ? "dark" : "light", overflow: wrap ? "wrap" : "scroll",
    }} />)}
  </div>;
}
