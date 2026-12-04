process.umask(0o077);
const { assertEmergencyOpen } = await import("./emergency-gate.mjs");
await assertEmergencyOpen(
  "/run/concord/control/emergency",
  process.env.CONCORD_INSTALLATION_ID,
);
await import("../../node_modules/@playwright/test/cli.js");
