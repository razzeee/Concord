import type { ContextDraft } from "@concord/contracts";
import { gitForgeDisplayName } from "@/lib/git-forge";

export function draftTypeLabel(draft: ContextDraft) {
  return draft.artifact.type.replaceAll("-", " ");
}

export function draftDisplayTitle(draft: ContextDraft) {
  return draft.artifact.title || `Untitled ${draftTypeLabel(draft)}`;
}

export function draftGuidance(draft: ContextDraft, provider?: string | null) {
  const isStory = draft.artifact.type === "story";
  const host = gitForgeDisplayName(provider);
  if (draft.status === "published")
    return isStory
      ? "Published. Open the story to read this version."
      : "Published. Open the document to read this version.";
  if (draft.status === "abandoned")
    return "Closed without publishing. Your saved work remains in history.";
  if (draft.status === "stale")
    return "The source changed since you started. Update your draft before continuing.";
  if (draft.status === "conflicted")
    return "Changes overlap. Compare them and choose what to keep.";
  if (draft.status === "publishing")
    return "Your request is processing. This page will update automatically.";
  if (draft.status === "reviewing") {
    switch (draft.review?.state) {
      case "closed":
        return "Review closed. Start a new draft to try again.";
      case "stale":
        return "The review source changed. Start a new draft from the latest version.";
      case "unavailable":
        return "Review status is unavailable. Concord is checking again.";
      case "approved":
        return host
          ? `Approved. A reviewer with merge permission must merge the pull request in ${host}.`
          : "Approved. A reviewer with merge permission must merge the pull request.";
      case "merged":
        return "Review merged. Concord is confirming publication.";
      default:
        return host
          ? `Waiting for review. Open the pull request in ${host} to review and merge it.`
          : "Waiting for review. Open the pull request to review and merge it.";
    }
  }
  return isStory
    ? "Edit your story below, save when ready, and check changes before publishing."
    : "Edit your draft, save when ready, and check changes before publishing.";
}
