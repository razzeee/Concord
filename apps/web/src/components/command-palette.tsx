import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { SearchIcon } from "lucide-react";
import type { ArtifactCollection, Workspace, WorkspaceAction } from "@concord/contracts";
import type { InteractiveThreadSummary } from "@/interactive-workbench-view";
import { Button } from "@/components/ui/button";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";

const destinations: Array<[string, string, WorkspaceAction[]?]> = [
  ["Overview", ""],
  ["Stories", "/modules/product", ["product.use"]],
  ["Design", "/modules/design", ["design.use"]],
  ["Documents", "/artifacts"],
  ["Code", "/code"],
  ["Workbench", "/workbench", ["engineering.use", "reviews.manage"]],
  ["Delivery", "/modules/delivery", ["delivery.use"]],
  ["Analysis sessions", "/sessions", ["engineering.use", "reviews.manage"]],
  ["AgentsView", "/agentsview", ["engineering.use", "reviews.manage"]],
  ["Sources", "/repositories", ["workspace.setup"]],
  ["Agents & skills", "/agents", ["engineering.use", "product.use", "workspace.setup"]],
  ["Members", "/members", ["members.manage"]],
  ["New story", "/modules/product#start-story", ["product.use"]],
];

export function CommandPalette({ api, openSettings }: { api: <T>(path: string) => Promise<T>; openSettings: () => void }) {
  const [open, setOpen] = useState(false);
  const { workspaceId } = useParams({ strict: false });
  const navigate = useNavigate();
  const base = `/workspaces/${workspaceId}`;
  const workspaces = useQuery({ queryKey: ["workspaces"], queryFn: () => api<Workspace[]>("/api/workspaces"), enabled: open });
  const workspace = workspaces.data?.find(w => w.id === workspaceId);
  const stories = useQuery({
    queryKey: ["workspaces", workspaceId, "palette", "stories"], queryFn: () => api<ArtifactCollection>(`/api${base}/artifacts?type=story`),
    enabled: open && !!workspace?.actions.includes("product.use"),
  });
  const threads = useQuery({
    queryKey: ["workspaces", workspaceId, "workbench", "threads"], queryFn: () => api<InteractiveThreadSummary[]>(`/api${base}/workbench/threads`),
    enabled: open && !!workspace,
  });
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen(value => !value);
      }
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, []);
  function item(label: string, href: string) {
    return <CommandItem key={href} value={`${label} ${href}`} onSelect={() => { setOpen(false); void navigate({ href }); }}>{label}</CommandItem>;
  }
  return <>
    <Button variant="ghost" size="sm" aria-label="Search commands" onClick={() => setOpen(true)}>
      <SearchIcon /><Kbd className="hidden sm:inline">{/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K"}</Kbd>
    </Button>
    <CommandDialog open={open} onOpenChange={setOpen}>
      <Command><CommandInput placeholder="Search pages, stories and threads…" /><CommandList>
        <CommandEmpty>No matches.</CommandEmpty>
        <CommandGroup heading="Actions">
          {item("Switch workspace", "/")}
          <CommandItem onSelect={() => { setOpen(false); openSettings(); }}>Account settings</CommandItem>
        </CommandGroup>
        {workspace && <CommandGroup heading={workspace.name}>{destinations.filter(([, , actions]) => !actions || actions.some(a => workspace.actions.includes(a))).map(([label, path]) => item(label, base + path))}</CommandGroup>}
        {!!stories.data?.artifacts.length && <CommandGroup heading="Published stories">{stories.data.artifacts.map(story => item(story.title ?? story.path, `${base}/artifact?path=${encodeURIComponent(story.path)}`))}</CommandGroup>}
        {!!threads.data?.length && <CommandGroup heading="Workbench threads">{threads.data.filter(thread => thread.status === "active").map(thread => item(thread.title, `${base}/workbench?thread=${thread.id}`))}</CommandGroup>}
      </CommandList></Command>
    </CommandDialog>
  </>;
}
