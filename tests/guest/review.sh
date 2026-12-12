#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
workspace="$API/api/workspaces/$WORKSPACE"
threads="$workspace/workbench/threads"
api() {
  curl -fsS --max-time 40 -b "$1" -H 'Origin: http://web.test' "${@:2}"
}
submit() {
  id=$(api "$AUTHOR" "$threads" --json "{\"title\":\"Review\", \"branch\":\"guest-$(uuidgen)\",\"agentProfileId\":\"$PROFILE\"}" | jq -er .id)
  thread="$threads/$id"
  api "$AUTHOR" "$thread/messages" --json "{\"content\":\"Request command\",\"requestId\":\"$(uuidgen)\"}" >/dev/null
  for _ in {1..40}; do
    api "$REVIEWER" "$thread" > "$ROOT/view"
    if jq -e '.commands[0]' "$ROOT/view" > "$ROOT/request"; then break; fi
    sleep .1
  done
  jq -e --arg state "$1" --arg actor "$ACTOR" --arg thread "$id" \
    '.status==$state and .requestedByUserId==$actor and .capture.threadId==$thread' "$ROOT/request" || { cat "$ROOT/view" >&2; exit 1; }
  command="$workspace/analysis-sessions/$(jq -r .request.analysisSessionId "$ROOT/request")/commands/$(jq -r .id "$ROOT/request")"
  digest=$(jq -er .digest "$ROOT/request")
}
review() {
  if [[ ${TEST_GUEST_ACCEPTANCE:-} == 1 ]]; then
    node review.mjs "$1" "$id" "$digest"
  else
    api "$REVIEWER" "$command/${1,,}" --json "{\"expectedDigest\":\"$digest\"}" >/dev/null
  fi
}
dispatch() {
  node dispatch.mjs "$(jq -er .id "$ROOT/request")" "${1:-}"
  api "$REVIEWER" "$thread" | jq -e '.commands[0]' > "$ROOT/receipt"
  jq -e --arg digest "$digest" '.status=="completed" and .execution.result.commandDigest==$digest and .execution.result.runtime.kind=="qemu-kvm" and .execution.result.exitCode==0' "$ROOT/receipt" || { cat "$ROOT/receipt" >&2; exit 1; }
}
submit waiting_for_approval
jq -e '.capture.reviewDiff | contains("+approved")' "$ROOT/request"
echo later > "$CONCORD_WORKTREE_ROOT/$WORKSPACE/worktrees/$id/story"
review Approve
status=0
node dispatch.mjs "$(jq -er .id "$ROOT/request")" interrupt || status=$?
test "$status" = 77
dispatch recover
jq -e --arg reviewer "$REVIEWER_ID" '.review.reviewerUserId==$reviewer and .execution.result.changedFiles.files==[
  {path:"README.md",change:"mode_changed"}, {path:"output",change:"added"}, {path:"story",change:"added"}
]' "$ROOT/receipt"
for artifact in stdout diff; do
  api "$REVIEWER" "$command/artifacts/$artifact" > "$ROOT/$artifact"
  echo "$(jq -r ".execution.result.$artifact | (.artifact // .).checksum" "$ROOT/receipt")  $ROOT/$artifact" | sha256sum -c -
done
grep -Fx 'approved ["two words","$(id); *"]' "$ROOT/stdout"
grep -Fx '+result' "$ROOT/diff"
grep -Fx '+approved' "$ROOT/diff"
grep -Fx later "$CONCORD_WORKTREE_ROOT/$WORKSPACE/worktrees/$id/story"
test ! -e "$CONCORD_WORKTREE_ROOT/$WORKSPACE/worktrees/$id/output"
submit waiting_for_approval
review Deny
api "$AUTHOR" "$thread" | jq -e '.commands[0] | .status=="review_denied" and .execution==null'
node dispatch.mjs "$(jq -er .id "$ROOT/request")" denied
submit policy_denied
jq -e '.execution==null' "$ROOT/request"
node dispatch.mjs "$(jq -er .id "$ROOT/request")" denied
submit execution_queued
dispatch
jq -e '.execution.result.stdout.head | contains("README.md")' "$ROOT/receipt"
echo "Reviewed capture passed"
