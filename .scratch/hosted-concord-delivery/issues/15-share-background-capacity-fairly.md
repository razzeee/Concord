# 15: Share background capacity fairly

**What to build:** Protect interactive work across owners, bound background concurrency and show delayed or failed work. Keep operator-supplied compute independent.

**Blocked by:** 04: Preserve personal ownership

**Status:** completed

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Queue expensive work from multiple workspaces under one owner and another owner's workspace. Verify both owners progress under bounded concurrency.
- [x] Keep sign-in, drafting and authorized publication available under pressure. Explain delayed and failed jobs and allow safe retry.
- [x] Exhaust an optional compute allowance and confirm it cannot disable operator resources or ordinary synchronization. Preserve existing on-premises defaults.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local evidence

On disposable PostgreSQL 17 without hosted credentials, two simultaneous dispatchers previously sent six jobs for three requests. The worker tests now exercise four workspaces across three owners. A waiting owner gets the next free slot before a second workspace under an owner who just had a turn. An active analysis fills its owner's allowance. Publication, review recovery, repository synchronization and configured Runner commands still reach their queues. These checks cover dispatch, not a live Runner launch.

The API test signs in, saves and rebases a Story draft and requests publication with 25 analysis jobs pending. Playwright checks the wait explanation, cancellation and retry with cleared credentials on desktop and narrow screens. Before the change the receipt said only "Queued" and the form reported a running import.

With `TEST_DATABASE_URL` set to a disposable database, run:

```sh
pnpm --filter @concord/worker exec vitest run src/service.test.ts -t 'shares expensive|exhausted owner|reuses the same queue|pg-boss dispatches'
pnpm --filter @concord/api exec vitest run src/app.test.ts -t 'an incomplete story can rebase'
pnpm test:e2e workspace-import.spec.ts -g 'handles destructive'
```

## Upgrade and recovery

Set `CONCORD_FAIR_DISPATCH=true` on all pilot workers together. Imports and analysis share two slots. Repository synchronization and indexing have two separate slots. Each owner can hold one slot in each group. Queued jobs and retries keep their slots. Existing jobs can finish before the worker admits more. Publication, review recovery and configured Runner commands use their existing queues outside these limits.

No migration or backfill is required. Leave the setting unset for the existing on-premises dispatch order and batch size. To roll back, unset it and restart the workers. Keep the outbox and pg-boss jobs intact. Do not resubmit pending work.
