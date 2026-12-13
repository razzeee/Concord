# 04: How do unlimited workspaces fit the pilot budget?

Type: grilling
Status: resolved
Blocked by: 01

## Question

Which resources count toward a person's or organization's allowance when one owner creates many workspaces? Decide how the provisional 1 GB allowance, invitations, concurrency, schedules and retention interact. Define what remains usable at the limit and what measurements would pause enrollment.

## Answer

The [pilot operating limits](https://github.com/razzeee/Concord-context/blob/main/context/product/decisions/hosted-concord.md#operating-limits) treat EUR 50 per month as a planning target and 1 GB per workspace as a warning threshold. Neither triggers a cutoff. Monitor costs internally and review excess storage manually. Apply abuse controls without user or organization quotas.

Use fair scheduling and installation-wide concurrency limits. Slow expensive jobs first. Pause registration if reliability or [continued operation](10-funding.md) is at risk. Preserve authored work, conversations and evidence until explicitly deleted. [What can the shared installation retain and operate?](11-shared-service.md) will define the reliability signals and thresholds.
