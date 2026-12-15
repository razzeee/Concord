import { z } from "zod";

export const diffPreferencesSchema = z.strictObject({
  layout: z.enum(["unified", "split"]),
  ignoreWhitespace: z.boolean(),
  minimizeComments: z.boolean(),
  compact: z.boolean(),
  wrap: z.boolean(),
});

export type DiffPreferences = z.infer<typeof diffPreferencesSchema>;

export const defaultDiffPreferences: DiffPreferences = {
  layout: "unified",
  ignoreWhitespace: false,
  minimizeComments: false,
  compact: false,
  wrap: false,
};

export const updateDiffPreferencesSchema = diffPreferencesSchema.partial();

export const diffComparisonKeySchema = z.string().regex(/^[a-f0-9]{64}$/);

export const updateDiffSeenSchema = z.strictObject({
  path: z
    .string()
    .min(1)
    .max(4096)
    .refine((path) => !path.includes("\0")),
  seen: z.boolean(),
});

export const diffSeenSchema = z.array(updateDiffSeenSchema.shape.path);
