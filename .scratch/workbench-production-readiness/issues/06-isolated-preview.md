# 06: Open an isolated exploratory preview

**What to build:** An engineer can open a disposable browser for a pinned capture of uncommitted changes without selecting a Story criterion.

**Blocked by:** None (can start immediately)

**Status:** completed

**External prerequisites:** Verify isolation and hard disk limits with the pinned KVM guest image before starting a live preview with a synthetic account.

- [x] Show the capture identity, revision and expiry. Use an isolated synthetic account and restrict navigation to the preview.
- [x] Start only in a fresh QEMU/KVM guest on the dedicated non-root runner. Deny startup if the runner cannot verify the pinned image or preallocate fixed-size guest disks.
- [x] Enforce session duration and step limits. Close the browser and release resources on cancellation, expiry, disconnect, error or revision change.
- [x] Verify on the runner that a closed session cannot resume and that a new capture opens separately. Neither session creates a Browser check.

## Comments

The pinned KVM runner rejected a mismatched image, expired sessions and a 61st step. The API test opened two uncommitted versions, rejected a teammate's reload and blocked navigation to another origin. Editing the files or changing the Git revision closed the browser. Neither capture created a Browser check. Desktop and narrow browser tests used a simulated stream in both themes.
