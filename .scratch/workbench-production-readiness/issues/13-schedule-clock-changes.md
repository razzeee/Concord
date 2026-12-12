# 13: Verify Schedules across clock changes

**What to build:** A Schedule owner can use the preview to predict when recurring work will run, including across daylight saving changes.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Compare previewed occurrences with persisted Run history for a skipped local hour, a repeated local hour and a time zone without daylight saving.
- [ ] Trigger the same occurrence concurrently and replay it after a worker restart. Verify one Run for each intended occurrence.
- [ ] Verify the owner sees the correct next local time and Run outcome after reopening the Schedule. Record the time zones and dates used.
