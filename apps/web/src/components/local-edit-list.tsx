import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { localEdits, forgetEdit } from "@/lib/local-context-edit";
import { Button } from "@/components/ui/button";

export function LocalEditList({
  workspaceId,
  workspaceSlug,
  user,
  stories,
  path,
}: {
  workspaceId: string;
  workspaceSlug: string;
  user: string;
  stories: boolean;
  path?: string;
}) {
  const [, refresh] = useState(0);
  const entries = localEdits(workspaceId, user).filter(
    ({ edit }) =>
      (edit.artifact.type === "story") === stories &&
      (!path || edit.path === path),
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
              onClick={() => {
                forgetEdit(workspaceId, user, edit.requestId);
                refresh((value) => value + 1);
              }}
            >
              Discard unsaved edits
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
