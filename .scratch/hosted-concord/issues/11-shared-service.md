# 11: What can the shared installation retain and operate?

Type: grilling
Status: resolved
Blocked by: 04, 05, 07, 15, 16, 17, 18

## Question

Which production baselines and stop conditions govern each rollout stage? How do we verify hosted limits cannot affect operator-provided resources?

Decide how shared workers, database records, caches, artifacts and execution journals stay isolated. Define allowed operational metrics, recovery objectives, deletion notice and the load at which the initial single-host deployment must stop accepting work.

## Answer

Follow the [shared installation decision](https://github.com/razzeee/Concord-context/blob/main/context/product/decisions/shared-installation.md) and [rollout requirements](https://github.com/razzeee/Concord-context/blob/main/context/product/requirements/rollout-parity.md).

Start with one Linux Compose host, independent backups and best-effort availability. Keep filesystem storage, shared PostgreSQL and shared workers. Require a concrete reason before introducing row-level security or distributed infrastructure. Use external Git and Penpot for the pilot. Users supply execution runners. Preserve bundled services and instance runners on premises.

Scope private data and caches to the workspace. Recheck job authority before execution and publication. Restrict exceptional operator access to a time-limited, audited procedure. Test isolation across workspaces on each rollout, including revocation and concurrent transfers. Use the same images and staged migrations everywhere. Introduce the [architecture checks](19-architecture-tests.md) before substantial hosted changes.

Track service health, capacity, queue delays and costs without collecting content or secrets. Schedule background work fairly by owner. Protect interactive work first. During outages, preserve pending work and allow operations whose authorization and dependencies can still be verified.

Use provisional hosted disk thresholds. At 70%, investigate growth and reclaim reproducible caches. At 80%, slow storage-intensive jobs. At 90%, pause registration and large imports. At 95%, restrict nonessential writes. Validate thresholds against measured headroom. Preserve authored work, evidence and recovery journals. Keep hosted limits out of existing on-premises defaults.

Back up daily and test restores monthly. Target 24 hours each for maximum data loss and time to restore. Allow owners 30 days to recover a deleted workspace. Give 90 days' notice before voluntary shutdown.

Compare candidate workflows with the previous release on hosted, fresh Compose and upgraded Compose installations. Block promotion on failed or skipped required checks. While production has one user, revert ordinary changes without a rehearsal. Back up before risky changes and verify recovery before destructive or irreversible changes. Reassess before the first external invitation.
