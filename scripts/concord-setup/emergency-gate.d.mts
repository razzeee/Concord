export function readEmergency(
  root: string,
  installationId: string,
  trustedUid?: number,
): Promise<{ installationId: string; generation: number; active: boolean }>;
export function assertEmergencyOpen(
  root: string,
  installationId: string,
  expectedGeneration?: number,
  trustedUid?: number,
): Promise<number>;
export function guardedStart<T>(
  check: (generation?: number) => Promise<number>,
  start: () => Promise<T>,
  stop: (value: T | undefined) => Promise<void>,
): Promise<T>;
