import { z } from "zod";

const uuidSchema = z.string().uuid();

export const moderationScopeSchema = z.object({
  scope: z.enum(["workspace", "organization"]),
  id: uuidSchema,
  name: z.string(),
  organizationId: uuidSchema.nullable(),
  suspended: z.boolean(),
});
export const changeSuspensionSchema = moderationScopeSchema
  .omit({ name: true, organizationId: true })
  .extend({ reason: z.string().trim().min(1).max(500) })
  .strict();

const reportReason = z.string().trim().min(1).max(2000);
const target = z.enum(["account", "workspace", "contribution", "reply"]);
export const submitReportSchema = z.strictObject({
  target,
  revision: uuidSchema,
  contributor: z.int().nonnegative().optional(),
  commentId: uuidSchema.optional(),
  reason: reportReason,
});
export const reportDecisionSchema = z.strictObject({
  outcome: z.enum(["upheld", "dismissed"]),
  reason: reportReason,
});
export const abuseReportSchema = z.object({
  id: uuidSchema,
  reporterId: uuidSchema,
  target,
  targetId: uuidSchema,
  publicUrl: z.string().nullable(),
  revision: uuidSchema,
  reason: reportReason,
  createdAt: z.string().datetime(),
  decision: reportDecisionSchema
    .extend({
      actorId: uuidSchema,
      decidedAt: z.string().datetime(),
    })
    .nullable(),
});
export type AbuseReport = z.infer<typeof abuseReportSchema>;

export const invitationPolicySchema = z
  .object({
    paused: z.boolean(),
    revision: z.int().nonnegative(),
  })
  .strict();

export const normalizedEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email()
  .max(320);

export const oidcIssuerSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine((value) => {
    const url = URL.parse(value);
    return Boolean(
      url &&
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      !value.includes("/.well-known/"),
    );
  }, "OIDC issuer must be an HTTPS issuer URL without credentials, query, fragment, or /.well-known/");

export const oidcSubjectSchema = z.string().trim().min(1).max(255);

export const adminUserOidcIdentitySchema = z
  .object({
    issuer: z.string().min(1),
    subject: z.string().min(1),
  })
  .strict();

export const adminUserSchema = z
  .object({
    id: uuidSchema,
    email: z.string().email(),
    name: z.string().min(1),
    avatarUrl: z.string().nullable().optional(),
    isAdministrator: z.boolean(),
    deactivatedAt: z.string().datetime().nullable().default(null),
    suspended: z.boolean().default(false),
    createdAt: z.string().datetime(),
    oidcIdentities: z.array(adminUserOidcIdentitySchema),
  })
  .strict();

export const adminUsersResponseSchema = z
  .object({
    users: z.array(adminUserSchema),
    configuredOidcIssuer: z.string().nullable(),
  })
  .strict();

export const handleSchema = z.string().regex(/^[a-z0-9_]{1,30}$/);
export const handleSuggestionSchema = z.object({
  handle: handleSchema,
  domain: z.string(),
});
export const completeOidcSignupSchema = z.strictObject({
  handle: handleSchema,
});
export const oidcSignupResultSchema = z.object({ signedIn: z.boolean() });

export const createAdminUserSchema = z
  .object({
    handle: handleSchema,
    name: z.string().trim().min(1).max(120),
    email: normalizedEmailSchema,
    password: z.string().min(12).max(256),
    isAdministrator: z.boolean().default(false),
  })
  .strict();

export const verifySignupSchema = createAdminUserSchema
  .omit({ isAdministrator: true })
  .extend({ token: z.string().regex(/^[\w-]{43}$/) });

export const updateAdminUserSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    email: normalizedEmailSchema.optional(),
    isAdministrator: z.boolean().optional(),
    deactivated: z.boolean().optional(),
    suspension: z
      .object({
        suspended: z.boolean(),
        reason: z.string().trim().min(1).max(500),
      })
      .strict()
      .optional(),
    password: z.string().min(12).max(256).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.suspension
        ? Object.keys(value).length === 1
        : value.name !== undefined ||
          value.email !== undefined ||
          value.isAdministrator !== undefined ||
          value.deactivated !== undefined ||
          value.password !== undefined,
    { message: "Provide at least one account update" },
  );

export const startImpersonationSchema = z
  .object({
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export const linkOidcIdentitySchema = z
  .object({
    issuer: oidcIssuerSchema,
    subject: oidcSubjectSchema,
  })
  .strict();

export const unlinkOidcIdentitySchema = z
  .object({
    issuer: z.string().min(1).max(2048),
    subject: z.string().min(1).max(255),
  })
  .strict();

export const oidcEmailDomainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(253)
  .regex(
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/,
    "Email domain must be a valid domain name such as company.com",
  );

export const registrationModeSchema = z.enum(["closed", "public"]);
export const signupOptionsSchema = z.object({
  version: z.string().nullable(),
  oidc: z.boolean().optional(),
});
export const oidcStartSchema = z.object({
  signup: z.string().min(1).max(100).optional(),
});
export const requestSignupSchema = z.strictObject({
  email: normalizedEmailSchema,
  version: z.string().min(1).max(100),
});

export const saveRegistrationPolicySchema = z
  .object({
    mode: registrationModeSchema,
    revision: z.int().nonnegative(),
  })
  .strict();

export const registrationPolicySchema = saveRegistrationPolicySchema.extend({
  source: z.enum(["database", "environment", "unavailable"]),
});

export const adminOidcProviderSchema = z
  .object({
    source: z.enum(["none", "environment", "database"]),
    enabled: z.boolean(),
    issuer: z.string().nullable(),
    clientId: z.string().nullable(),
    clientSecretConfigured: z.boolean(),
    autoProvisionUsers: z.boolean(),
    allowedEmailDomains: z.array(z.string()),
    callbackUrl: z.string(),
    httpsReady: z.boolean(),
    updatedAt: z.string().datetime().nullable(),
  })
  .strict();

export const saveAdminOidcProviderSchema = z
  .object({
    enabled: z.boolean().default(true),
    issuer: oidcIssuerSchema,
    clientId: z.string().trim().min(1).max(255),
    clientSecret: z.string().trim().min(1).max(4096).optional(),
    autoProvisionUsers: z.boolean().default(true),
    allowedEmailDomains: z
      .array(oidcEmailDomainSchema)
      .max(64)
      .default([])
      .transform((domains) => [...new Set(domains)]),
  })
  .strict();

export type AdminUserOidcIdentity = z.infer<typeof adminUserOidcIdentitySchema>;
export type AdminUser = z.infer<typeof adminUserSchema>;
export type AdminUsersResponse = z.infer<typeof adminUsersResponseSchema>;
export type CreateAdminUser = z.infer<typeof createAdminUserSchema>;
export type UpdateAdminUser = z.infer<typeof updateAdminUserSchema>;
export type StartImpersonation = z.infer<typeof startImpersonationSchema>;
export type LinkOidcIdentity = z.infer<typeof linkOidcIdentitySchema>;
export type UnlinkOidcIdentity = z.infer<typeof unlinkOidcIdentitySchema>;
export type AdminOidcProvider = z.infer<typeof adminOidcProviderSchema>;
export type SaveAdminOidcProvider = z.infer<typeof saveAdminOidcProviderSchema>;
