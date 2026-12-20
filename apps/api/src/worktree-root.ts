export function configuredWorktreeRoot() {
  return process.env.WERKLI_WORKTREE_ROOT || "/var/lib/werkli-worktrees";
}
