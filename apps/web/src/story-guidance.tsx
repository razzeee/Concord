import type { ContextDraft } from "@concord/contracts";

export function draftGuidance(draft: ContextDraft) {
  if (draft.status === "published") return "Published. Open the story to read this version.";
  if (draft.status === "abandoned") return "Closed without publishing. Your saved work remains in history.";
  if (draft.status === "stale") return "The source changed since you started. Update your draft before continuing.";
  if (draft.status === "conflicted") return "Changes overlap. Compare them and choose what to keep.";
  if (draft.status === "publishing") return "Your request is processing. This page will update automatically.";
  if (draft.status === "reviewing") {
    switch (draft.review?.state) {
      case "closed": return "Review closed. Start a new draft to try again.";
      case "stale": return "The review source changed. Start a new draft from the latest version.";
      case "unavailable": return "Review status is unavailable. Concord is checking again.";
      case "approved": return "Approved. A reviewer with merge permission must merge the pull request in Forgejo.";
      case "merged": return "Review merged. Concord is confirming publication.";
      default: return "Waiting for review. Open the pull request in Forgejo to review and merge it.";
    }
  }
  return "Edit your story below, save when ready, and check changes before publishing.";
}

export function StorySteps({ stage, review }: { stage: number; review: boolean }) {
  const labels = ["Write and save", "Check changes", review ? "Request review" : "Publish story"];
  return <ol aria-label="Story publication steps" className="my-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
    {labels.map((label, index) => <li key={label} aria-current={stage === index ? "step" : undefined} className="flex items-center gap-3 rounded-md border px-4 py-3 text-sm aria-[current=step]:border-primary aria-[current=step]:bg-accent">
      <span aria-hidden="true" className="text-muted-foreground">{index + 1}.</span>{label}
    </li>)}
  </ol>;
}
