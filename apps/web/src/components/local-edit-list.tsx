import { useState, useEffect } from "react";
import { Link } from "@tanstack/react-router";
import { localEdits, discardEdit } from "@/lib/local-context-edit";
import { Button } from "@/components/ui/button";
import { restoreEditSearch } from "@/lib/artifact-navigation";
import type { ProductNavigationContext } from "@/lib/artifact-navigation";

export function LocalEditList({
  workspaceId,
  workspaceSlug,
  user,
  stories,
  documents,
}: {
  workspaceId: string;
  workspaceSlug: string;
  user: string;
  stories: boolean;
  documents?: ProductNavigationContext["documents"];
}) {
  const [, refresh] = useState(0);
  useEffect(() => {
    const changed = () => refresh((value) => value + 1);
    window.addEventListener("context-edits-changed", changed);
    window.addEventListener("storage", changed);
    return () => {
      window.removeEventListener("context-edits-changed", changed);
      window.removeEventListener("storage", changed);
    };
  }, []);
  const entries = localEdits(workspaceId, user).filter(
    ({ edit, fromDocuments }) =>
      (edit.artifact.type === "story") === stories ||
      (!stories && fromDocuments),
  );
  if (!entries.length) return null;
  return (
    <section
      aria-label="Unsaved edits on this device"
      className="min-w-0 border-s-2 border-warning bg-muted/40 px-4 py-3 text-sm"
    >
      <h2 className="font-semibold">Unsaved edits on this device</h2>
      <ul className="mt-1 divide-y">
        {entries.map(({ edit, savedAt, storageId, snapshot }) => (
          <li
            key={storageId}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1"
          >
            <Link
              to="/$workspaceSlug/changes/$editId"
              params={{ workspaceSlug, editId: storageId }}
              search={restoreEditSearch(stories, documents)}
              className="min-w-0 basis-full font-medium wrap-anywhere text-primary underline-offset-4 hover:underline sm:flex-1"
            >
              Restore unsaved edits:{" "}
              {edit.artifact.title ||
                (edit.artifact.type === "story"
                  ? "Untitled story"
                  : "Untitled document")}
            </Link>
            <time
              className="me-auto text-xs text-muted-foreground"
              dateTime={new Date(savedAt).toISOString()}
            >
              {new Date(savedAt).toLocaleString(undefined, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </time>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                discardEdit(workspaceId, user, storageId, snapshot)
              }
            >
              Discard unsaved edits
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
