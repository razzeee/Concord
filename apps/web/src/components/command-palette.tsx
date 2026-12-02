import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { SearchIcon } from "lucide-react";
import type { ArtifactCollection, Capability, Workspace, WorkspaceAction } from "@concord/contracts";
import type { InteractiveThreadSummary } from "@/interactive-workbench-view";
import { Button } from "@/components/ui/button";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";

const destinations: Array<{ label: string; path: string; capability?: Capability; actions?: WorkspaceAction[] }> = [
  { label: "Overview", path: "" },
  { label: "Stories", path: "/modules/product", capability: "product" },
  { label: "Design", path: "/modules/design", capability: "design" },
  { label: "Documents", path: "/artifacts" },
  { label: "Code", path: "/code" },
  { label: "Workbench", path: "/workbench" },
  { label: "Delivery", path: "/modules/delivery", capability: "delivery" },
  { label: "Analysis sessions", path: "/sessions" },
  { label: "AgentsView", path: "/agentsview" },
  { label: "Sources", path: "/repositories", actions: ["workspace.setup"] },
  { label: "Agents & skills", path: "/agents", actions: ["engineering.use", "product.use", "workspace.setup"] },
  { label: "Members", path: "/members", actions: ["members.manage"] },
  { label: "New story", path: "/modules/product#start-story", actions: ["product.use"] },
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
    enabled: open && !!workspace?.capabilities.includes("product"),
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
  const shortcutLabel = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K";
  return <>
    <Button
      variant="outline"
      size="sm"
      aria-label="Search or jump to commands"
      onClick={() => setOpen(true)}
      className="h-8 gap-2 bg-background/60 px-2.5 text-muted-foreground hover:text-foreground sm:w-56 sm:justify-between"
    >
      <span className="flex items-center gap-2 truncate">
        <SearchIcon className="size-3.5 shrink-0" />
        <span className="hidden text-xs font-normal sm:inline">Search or jump to…</span>
      </span>
      <Kbd className="hidden sm:inline-flex">{shortcutLabel}</Kbd>
    </Button>
    <CommandDialog open={open} onOpenChange={setOpen}>
      <Command><CommandInput placeholder="Search pages, stories and threads…" /><CommandList>
        <CommandEmpty>No matches.</CommandEmpty>
        <CommandGroup heading="Actions">
          {item("Switch workspace", "/")}
          <CommandItem onSelect={() => { setOpen(false); openSettings(); }}>Account settings</CommandItem>
        </CommandGroup>
        {workspace && (
          <CommandGroup heading={workspace.name}>
            {destinations
              .filter(({ capability, actions }) =>
                (!capability || workspace.capabilities.includes(capability))
                && (!actions || actions.some(a => workspace.actions.includes(a))),
              )
              .map(({ label, path }) => item(label, base + path))}
          </CommandGroup>
        )}
        {!!stories.data?.artifacts.length && <CommandGroup heading="Published stories">{stories.data.artifacts.map(story => item(story.title ?? story.path, `${base}/artifact?path=${encodeURIComponent(story.path)}`))}</CommandGroup>}
        {!!threads.data?.length && <CommandGroup heading="Workbench threads">{threads.data.filter(thread => thread.status === "active").map(thread => item(thread.title, `${base}/workbench?thread=${thread.id}`))}</CommandGroup>}
      </CommandList></Command>
    </CommandDialog>
  </>;
}
