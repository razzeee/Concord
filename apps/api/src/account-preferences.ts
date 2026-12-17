import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { SessionUser } from "@concord/auth";
import {
  normalizeThemeConfig,
  diffComparisonKeySchema,
  diffPreferencesSchema,
  updateDiffPreferencesSchema,
  updateDiffSeenSchema,
  updateThemePreferenceSchema,
  validateThemeConfigReferences,
} from "@concord/contracts";
import { type createDatabase, diffFilesSeen, users } from "@concord/database";
import { ExtensionHttpError } from "./extension-http-error.js";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

interface AccountAccess {
  requireUser(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<SessionUser | null>;
  lockAccount(
    tx: Transaction,
    request: FastifyRequest,
    userId: string,
  ): Promise<SessionUser>;
}

export function registerAccountPreferenceRoutes(
  app: FastifyInstance,
  db: Database,
  { requireUser, lockAccount }: AccountAccess,
) {
  app.get("/api/account/theme", async (request, reply) => {
    const user = await requireUser(request, reply);
    return user
      ? {
          themePreference: user.themePreference,
          themeConfig: user.themeConfig,
        }
      : undefined;
  });

  app.patch("/api/account/theme", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const input = updateThemePreferenceSchema.parse(request.body);
    if (input.themeConfig) {
      const refError = validateThemeConfigReferences(input.themeConfig);
      if (refError) {
        throw new ExtensionHttpError(400, "invalid_theme_config", refError);
      }
    }
    const updates: {
      themePreference?: typeof users.$inferInsert.themePreference;
      themeConfig?: typeof users.$inferInsert.themeConfig;
    } = {};
    if (input.themePreference !== undefined) {
      updates.themePreference = input.themePreference;
    }
    if (input.themeConfig !== undefined) {
      updates.themeConfig = input.themeConfig;
    }
    const [updated] = await db
      .update(users)
      .set(updates)
      .where(eq(users.id, user.id))
      .returning({
        themePreference: users.themePreference,
        themeConfig: users.themeConfig,
      });
    if (!updated)
      throw new ExtensionHttpError(
        404,
        "user_not_found",
        "Account was not found",
      );
    return {
      themePreference: updated.themePreference,
      themeConfig: normalizeThemeConfig(updated.themeConfig),
    };
  });

  app.get("/api/account/diff-preferences", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const [account] = await db
      .select({ preferences: users.diffPreferences })
      .from(users)
      .where(eq(users.id, user.id));
    return diffPreferencesSchema.parse(account?.preferences);
  });

  app.patch("/api/account/diff-preferences", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const input = updateDiffPreferencesSchema.parse(request.body);
    const [account] = await db
      .update(users)
      .set({
        diffPreferences: sql`${users.diffPreferences} || ${JSON.stringify(input)}::jsonb`,
      })
      .where(and(eq(users.id, user.id), isNull(users.deletedAt)))
      .returning({ preferences: users.diffPreferences });
    if (!account)
      throw new ExtensionHttpError(
        404,
        "user_not_found",
        "Account was not found",
      );
    return account.preferences;
  });

  app.get("/api/account/diff-seen/:comparisonKey", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const comparisonKey = diffComparisonKeySchema.parse(
      (request.params as { comparisonKey: string }).comparisonKey,
    );
    const files = await db
      .select({ path: diffFilesSeen.path })
      .from(diffFilesSeen)
      .where(
        and(
          eq(diffFilesSeen.userId, user.id),
          eq(diffFilesSeen.comparisonKey, comparisonKey),
        ),
      );
    return files.map(({ path }) => path);
  });

  app.put("/api/account/diff-seen/:comparisonKey", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const comparisonKey = diffComparisonKeySchema.parse(
      (request.params as { comparisonKey: string }).comparisonKey,
    );
    const { path, seen } = updateDiffSeenSchema.parse(request.body);
    const pathHash = createHash("sha256").update(path).digest("hex");
    await db.transaction(async (tx) => {
      await lockAccount(tx, request, user.id);
      if (seen) {
        await tx
          .insert(diffFilesSeen)
          .values({ userId: user.id, comparisonKey, pathHash, path })
          .onConflictDoNothing();
      } else {
        await tx
          .delete(diffFilesSeen)
          .where(
            and(
              eq(diffFilesSeen.userId, user.id),
              eq(diffFilesSeen.comparisonKey, comparisonKey),
              eq(diffFilesSeen.pathHash, pathHash),
            ),
          );
      }
    });
    return { path, seen };
  });
}
