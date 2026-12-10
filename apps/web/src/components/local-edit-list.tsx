import { useState, useEffect } from "react";
import { Link } from "@tanstack/react-router";
import { localEdits, discardEdit } from "@/lib/local-context-edit";
import { Button } from "@/components/ui/button";

export function LocalEditList({
  workspaceId,
  workspaceSlug,
  user,
  stories,
}: {
  workspaceId: string;
  workspaceSlug: string;
  user: string;
  stories: boolean;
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
    ({ edit }) => (edit.artifact.type === "story") === stories,
  );
  if (!entries.length) return null;
  return (
    <section aria-label="Unsaved edits on this device">
      <h2 className="font-semibold">Unsaved edits on this device</h2>
      <ul>
        {entries.map(({ edit, savedAt }) => (
          <li
            key={edit.requestId}
            className="flex flex-wrap items-center gap-3"
          >
            <Link
              to="/$workspaceSlug/changes/$editId"
              params={{ workspaceSlug, editId: edit.requestId }}
              search={{ restore: true }}
            >
              Restore unsaved edits:{" "}
              {edit.artifact.title ||
                (stories ? "Untitled story" : "Untitled document")}
            </Link>
            <time dateTime={new Date(savedAt).toISOString()}>
              {new Date(savedAt).toLocaleString()}
            </time>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => discardEdit(workspaceId, user, edit.requestId)}
            >
              Discard unsaved edits
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
