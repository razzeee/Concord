import { z } from "zod";

export const supervisorResultSchema = z
  .object({
    version: z.literal("command-supervisor-v1"),
    operation: z.string().uuid(),
    state: z.enum(["running", "terminal"]),
    configurationDigest: z.string().regex(/^[0-9a-f]{64}$/),
    stdoutChecksum: z.string().regex(/^[0-9a-f]{64}$/),
    stderrChecksum: z.string().regex(/^[0-9a-f]{64}$/),
    diffChecksum: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable(),
    reason: z.enum([
      "process_exited",
      "cancelled",
      "wall_time_limit",
      "stdout_limit",
      "stderr_limit",
      "sandbox_setup_failed",
      "collection_failed",
      "disk_limit",
      "memory_limit",
      "process_limit",
      "changed_file_limit",
      "diff_limit",
    ]),
    exitCode: z.number().int().min(0).max(255).nullable(),
    signal: z
      .string()
      .regex(/^SIG[A-Z0-9]+$/)
      .nullable(),
    startedAt: z.string().datetime(),
    completedAt: z.string().datetime(),
    stdoutBytes: z.number().int().min(0).max(10485760),
    stderrBytes: z.number().int().min(0).max(10485760),
    diffBytes: z.number().int().min(0).max(20971520).nullable(),
    diffBytesLowerBound: z.number().int().nonnegative().optional(),
    changedFiles: z
      .object({
        complete: z.boolean(),
        files: z
          .array(
            z
              .object({
                path: z.string().max(4096),
                previousPath: z.string().max(4096).optional(),
                change: z.enum([
                  "added",
                  "modified",
                  "deleted",
                  "renamed",
                  "mode_changed",
                ]),
              })
              .strict(),
          )
          .max(10000),
      })
      .strict(),
  })
  .strict();
export type SupervisorResult = z.infer<typeof supervisorResultSchema>;
