import { useState, useEffect, useMemo } from "react";
import { Link } from "@tanstack/react-router";
import {
  recoverableEdits,
  editDomain,
  discardEdit,
  submissionRecord,
} from "@/lib/local-context-edit";
import { Button } from "@/components/ui/button";
import { documentFilters, restoreEditSearch } from "@/lib/artifact-navigation";
import type { ProductNavigationContext } from "@/lib/artifact-navigation";

export function LocalEditList(props: Parameters<typeof useLocalEditList>[0]) {
  return useLocalEditList(props);
}

export function useLocalEditList({
  actions,
  workspaceId,
  workspaceSlug,
  user,
  stories,
  documents,
}: {
  actions: readonly string[];
  workspaceId: string;
  workspaceSlug: string;
  user: string | undefined;
  stories: boolean;
  documents?: ProductNavigationContext["documents"];
}) {
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const changed = () => refresh((value) => value + 1);
    window.addEventListener("context-edits-changed", changed);
    window.addEventListener("storage", changed);
    window.addEventListener("context-receipt-changed", changed);
    return () => {
      window.removeEventListener("context-edits-changed", changed);
      window.removeEventListener("storage", changed);
      window.removeEventListener("context-receipt-changed", changed);
    };
  }, []);
  const edits = useMemo(
    () => (user ? recoverableEdits(workspaceId, user) : []),
    [workspaceId, user, revision],
  );
  if (!user) return null;
  const entries = edits.filter(
    ({ edit, origin }) =>
      actions.includes(`${editDomain(edit)}.use`) &&
      ((edit.artifact.type === "story") === stories ||
        origin === (stories ? "product" : "artifacts")),
  );
  if (!entries.length) return null;
  const records = new Map(
    entries.map(({ storageId, edit }) => [
      storageId,
      submissionRecord(workspaceId, user, edit.requestId),
    ]),
  );
  const pending = new Set(
    [...records]
      .filter(([, record]) => record && !JSON.parse(record).missing)
      .map(([id]) => id),
  );
  const heading = pending.size
    ? "Edits and submissions on this device"
    : "Unsaved edits on this device";
  return (
    <section
      aria-label={heading}
      className="min-w-0 border-s-2 border-warning bg-muted/40 px-4 py-3 text-sm"
    >
      <h2 className="font-semibold">{heading}</h2>
      <ul className="mt-1 divide-y">
        {entries.map(({ edit, savedAt, storageId, snapshot, navigation }) => (
          <li
            key={storageId}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1"
          >
            <Link
              to="/$workspaceSlug/changes/$editId"
              params={{ workspaceSlug, editId: storageId }}
              search={
                navigation
                  ? {
                      ...navigation,
                      ...(!navigation.product &&
                        !navigation.documents &&
                        edit.artifact.type !== "story" && {
                          documents: documentFilters(),
                        }),
                      restore: true,
                    }
                  : restoreEditSearch(
                      documents,
                      stories && edit.artifact.type !== "story",
                    )
              }
              className="min-w-0 basis-full font-medium wrap-anywhere text-primary underline-offset-4 hover:underline sm:flex-1"
            >
              {pending.has(storageId)
                ? "Check submission"
                : "Restore unsaved edits"}
              :{" "}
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
                discardEdit(
                  workspaceId,
                  user,
                  storageId,
                  snapshot,
                  undefined,
                  records.get(storageId) ?? null,
                )
              }
            >
              {pending.has(storageId)
                ? "Discard local copy"
                : "Discard unsaved edits"}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
