# How can outbound runners serve private previews?

Type: research
Status: resolved
Blocked by: 07

## Question

Assess portable options for device pairing, authenticated outbound connections and preview forwarding. Cover reconnects, proxy compatibility, expiring participant grants, immediate revocation, browser origin separation and keeping the host network inaccessible. Preserve existing configured runners.

## Answer

The [connection research](https://github.com/razzeee/Concord/blob/a7dce7a0fed35b91445f02c1eb99a64713fdcbe3/docs/research/2026-12-13-hosted-runner-connections.md) recommends short-lived browser confirmation and device-bound credentials for new runners. Keep configured runners working without pairing. Prefer authenticated outbound WebSockets with an HTTPS fallback. Recheck grants and reconcile journals after reconnecting.

For the pilot, keep application code in the guest browser. Relay screenshots and approved inputs through expiring grants for each participant. Revoke a participant before delivering another frame without interrupting other viewers. Live pairing, proxy compatibility and revocation tests remain outstanding.
