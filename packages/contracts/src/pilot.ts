import { z } from "zod";

export const pilotMaintenanceSchema = z
  .object({
    version: z.literal("concord-maintenance-v1"),
    installationId: z.string().uuid(),
    poolId: z.string().uuid(),
    generation: z.number().int().positive(),
    phase: z.enum(["normal", "draining", "physical", "restoring", "blocked"]),
    owner: z
      .object({
        bootId: z.string().uuid(),
        pid: z.number().int().positive(),
        startTime: z.string().regex(/^\d+$/),
        pidNamespace: z.string().regex(/^\d+$/),
      })
      .strict()
      .nullable(),
    operations: z.array(z.string().uuid()).max(10000),
  })
  .strict();
export type PilotMaintenance = z.infer<typeof pilotMaintenanceSchema>;
