# pstack per-role model choices (Concord)

# defaults: 3
# budget: large (xhigh; litellm models capped at their top variant high)
feature, refactoring: litellm/claude-opus-us#high
bug-fix: litellm/claude-opus-us#high
perf-issue: litellm/claude-opus-us#high
hillclimb: litellm/claude-opus-us#high
judgment and prose: litellm/claude-opus-us#high
arena runners: litellm/gpt-6.2-sol-us#high, litellm/claude-opus-us#high, github-copilot/gemini-4-neon#xhigh
arena cross-judge pool: litellm/claude-opus-us#high, litellm/gpt-6.2-sol-us#high, github-copilot/gemini-4-neon#xhigh
swarm workers: litellm/claude-opus-us#high
interrogate reviewers: litellm/gpt-6.2-sol-us#high, litellm/claude-opus-us#high, github-copilot/gemini-4-neon#xhigh
