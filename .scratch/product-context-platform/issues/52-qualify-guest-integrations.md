# 52: Qualify grants and browser checks in command guests

**What to build:** Preserve reviewed access and browser evidence on the replacement runner.

**Blocked by:** [Issue #51](51-recover-guest-execution.md).

**Status:** completed

- [x] Run [Issue #15](15-control-network-secret-access.md) through the guest boundary. Verify one-use HTTPS and sealed secrets, denial, redaction and cleanup after cancellation or failure.
- [x] Run [Issue #1](../../story-browser-checks/issues/01-qualify-a-disposable-preview.md) against the pinned browser image. Record passed, failed and blocked results with authorized evidence.
- [x] Run isolation and signed-command acceptance on a disposable deployment. Record the revision, image identity and results.

## Verification

`pnpm test:guest:integrations` passed at `fcaf74652c6cc0a2342e94e45244107ee429f4cf` on x86-64 Linux 7.3.8 with QEMU 11.1.3, KVM and disposable PostgreSQL 17. The local image used `specpi-browser-qa` 0.3.0 and Chromium 151.0.7922.34.

| SHA-256       | Digest                                                             |
| ------------- | ------------------------------------------------------------------ |
| Kernel        | `905e668aae669e60dfc70fd247f3c51df1ab0cebe5e3ba9c09d6744c1bbc70cf` |
| Initramfs     | `c4911dbfd74bd505443d0fbff043b6766bec17ce29540934324fe62c3fdec2dc` |
| Receipt image | `cdc54cbd3cfb185823e725e3d37be6055ce2494849f0c26a3a9951ce7cde42af` |

The [isolation probe](../../../tests/guest/isolation.mjs) found no host or other workspace files, credentials, host sockets or external network access. The base rejected writes. The workspace filled after 1,003,487,232 bytes. CPU throttling, PID denial and memory kill counters increased. Collaborator review and recovery after runner exit passed.

The [grant tests](../../../packages/commands/src/index.test.ts) rejected self-review and a changed command. A second member approved the exact command and access. The guest read a sealed file and tried to disclose its value on both streams and in a filename. Exits 0 and 17 left no output artifacts, diff, filenames or secret in receipts or audit events. Another workspace could not use the grant. The relay denied a different origin and a second read. The approved listener saw one GET and observed the interrupted connection close within three seconds of the request. Reopening the journal denied reuse. Signed replay returned the same receipt without a second launch.

At 390 × 844, the [browser checks](../../../apps/api/src/story-browser-checks.test.ts) verified the PNG against the runner output through the API and MCP. Removing product access returned 403, restoring it returned the same image, and removing membership returned 404.

| Disposable preview revision                | Result  | Observation                                 |
| ------------------------------------------ | ------- | ------------------------------------------- |
| `bfc4e9f970da5e809cfccce5835a2d854ce69b20` | Passed  | Release notes remained listed after reload. |
| `20eeb724ef827711f295dcde73cb35298b5cf85d` | Failed  | The list was empty after reload.            |
| `f633c8fdbcf31b2b4200f0fdadc97088e9f8a42a` | Blocked | The contributor fixture was missing.        |

Missing preview configuration blocked dispatch. An oversized PNG left the optional check Passed and the required check Blocked.

## Disposable deployment

`pnpm test:isolation` and `pnpm test:acceptance` passed on KVM with disposable PostgreSQL. The acceptance run at `5dbdd022e71418fb985632b3ce35d7653752dc2f` used a fresh local image:

| SHA-256       | Digest                                                             |
| ------------- | ------------------------------------------------------------------ |
| Kernel        | `905e668aae669e60dfc70fd247f3c51df1ab0cebe5e3ba9c09d6744c1bbc70cf` |
| Initramfs     | `f33d3b64e90773f3d144a7d70b6793da4fd1b6da71ee5a50d81dcee0fc9a3687` |
| Receipt image | `ac02a4402dc49403241358b396b51b0eae5ad9d05da7b6a9eeb54977da79eba6` |

The [signed harness](../../../tests/guest/signed.mjs) used worker signatures, runner admission, PostgreSQL verification and source preparation against a local Git fixture. Both secret exits, HTTPS completion and cancellation, and the five-minute timeout returned replayable receipts. The guest could change its workspace but could not write to the code or context inputs.

The browser checks reported Passed at `12a7d4c13876256a401496de6e2720cfbbaae7e6`, Failed at `998b300526f0f83fa07e9bee45bdd6bf79efbea4` and Blocked at `952a9895b4083172fca1408402715f19eec5412e`, as expected. Repeat [guest qualification](../../../docs/runner-host.md#qualify-command-guests) with the production image before deployment.
