import { z } from "zod";

export const repositoryCredentialSchema = z
  .object({
    username: z.string().trim().min(1).max(200).optional(),
    token: z.string().min(1).max(4096),
  })
  .strict();
