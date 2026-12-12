# 13: Verify Schedules across clock changes

**What to build:** A Schedule owner can use the preview to predict when recurring work will run, including across daylight saving changes.

**Blocked by:** None (can start immediately)

**Status:** completed

- [x] Compare previewed occurrences with persisted Run history for a skipped local hour, a repeated local hour and a time zone without daylight saving.
- [x] Trigger the same occurrence concurrently and replay it after a worker restart. Verify one Run for each intended occurrence.
- [x] Verify the owner sees the correct next local time and Run outcome after reopening the Schedule. Record the time zones and dates used.

## Comments

The test compared preview and Run history in America/New_York on March 8 and November 1, 2026, and Asia/Kolkata from March 7 through March 9, 2026.
