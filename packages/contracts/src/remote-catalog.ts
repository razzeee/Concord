import { z } from "zod";

export const workspaceTokenPrefixPattern = /(?:werkli|concord)_(?:pat|mcp)_/
  .source;

const credential = z
  .string()
  .regex(new RegExp(`^(?!${workspaceTokenPrefixPattern})[A-Za-z0-9._~+/-]+=*$`))
  .max(4096);
export const webSearchSettingsSchema = z.object({
  version: z.int().nonnegative(),
  provider: z.literal("tavily").nullable(),
  credentialRef: z.uuid().nullable(),
  rotatedAt: z.iso.datetime().nullable(),
});
export const changeWebSearchSchema = z.union([
  z.strictObject({
    version: z.int().nonnegative(),
    provider: z.literal("tavily"),
    credential,
  }),
  z.strictObject({ version: z.int().nonnegative(), provider: z.null() }),
]);
export const createRemoteConnectionSchema = z.strictObject({
  endpoint: z.string().min(1).max(2048),
  credential: credential.optional(),
});

const contract = z.object({ type: z.literal("object") }).catchall(z.unknown());
export const remoteOperationSchema = z.object({
  name: z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/),
  description: z.string().max(4096).optional(),
  inputSchema: contract,
  outputSchema: contract.optional(),
});
export const catalogOperationSchema = remoteOperationSchema.extend({
  identity: z.string(),
  approved: z.boolean(),
});
export type CatalogOperation = z.infer<typeof catalogOperationSchema>;
export const remoteConnectionSchema = z.object({
  id: z.uuid(),
  origin: z.string(),
  version: z.number().int().positive(),
  status: z.enum([
    "disabled",
    "enabled",
    "changed",
    "unreachable",
    "unauthenticated",
  ]),
  repositoryIds: z.array(z.uuid()),
  profileIds: z.array(z.uuid()),
  checkedAt: z.iso.datetime().nullable(),
  credentialRef: z.uuid().nullable(),
  rotatedAt: z.iso.datetime().nullable(),
  operations: z.array(catalogOperationSchema),
  affectedProfiles: z.array(z.string()),
});
export type RemoteConnection = z.infer<typeof remoteConnectionSchema>;
const template = z.strictObject({
  version: z.int().nonnegative(),
  name: z.string().min(1).max(128),
  args: z.record(z.string(), z.unknown()),
});
export const scheduleDisclosureSchema = z.discriminatedUnion("action", [
  template.extend({ action: z.literal("preview") }),
  template.extend({
    action: z.literal("approve"),
    digest: z.string().length(64),
  }),
  z.strictObject({
    action: z.literal("clear"),
    version: template.shape.version,
  }),
]);
export const disclosureSettingsSchema = z.object({
  version: template.shape.version,
  approved: z.array(z.string()),
  tools: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      inputSchema: z.record(z.string(), z.unknown()),
    }),
  ),
  question: z.string().optional(),
  digest: z.string().optional(),
});
const edit = z.strictObject({
  version: z.number().int().positive(),
});
export const changeRemoteConnectionSchema = z.discriminatedUnion("action", [
  edit.extend({
    action: z.literal("enable"),
    repositoryIds: z.array(z.uuid()).min(1).max(100),
    profileIds: z.array(z.uuid()).min(1).max(100),
  }),
  edit.extend({ action: z.literal("disable") }),
  edit.extend({ action: z.literal("test") }),
  edit.extend({
    action: z.literal("rotate"),
    credential: credential.nullable(),
  }),
  edit.extend({ action: z.literal("remove") }),
  edit.extend({
    action: z.literal("review"),
    operations: z.array(z.string().max(180)).max(100),
    access: z.enum(["public", "read-only"]),
    confirmReadOnly: z.literal(true),
  }),
]);
