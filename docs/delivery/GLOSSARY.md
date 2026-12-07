# Delivery

In Delivery, reviewers inspect proposed changes to the application or its canonical context.

## Language

**PR code-review finding**:
A concern about a change in a pull request. Resolving a finding does not merge the change or publish canonical context.
_Avoid_: Story review finding, fix request

**Recheck**:
A review of an earlier **PR code-review finding** at a later commit. The reviewer reads the verdict and reason and decides whether to close the finding.
_Avoid_: Closure, merge approval
