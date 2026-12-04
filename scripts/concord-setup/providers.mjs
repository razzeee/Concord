const uuid = (value) =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
    value,
  );
const safePath = (value) =>
  typeof value === "string" && /^\/(?:[^/.][^/]*\/?)*$/.test(value);

function checkContext(context) {
  if (
    !context ||
    !uuid(context.installationId) ||
    !safePath(context.deploymentDir)
  )
    throw Error("provider_context_invalid");
}
function secret(value) {
  if (
    typeof value !== "string" ||
    !value.length ||
    value.length > 8192 ||
    // oxlint-disable-next-line no-control-regex
    /[\x00-\x1f\x7f]/.test(value)
  )
    throw Error("provider_secret_invalid");
  return value;
}

export const providerOperations = Object.freeze({
  postgres: Object.freeze({
    healthcheck: [
      "CMD",
      "pg_isready",
      "-U",
      "concord_install",
      "-d",
      "concord",
    ],
    role: {
      name: "concord_app",
      login: true,
      superuser: false,
      createdb: false,
      createrole: false,
      replication: false,
    },
  }),
  forgejo: Object.freeze({
    healthcheck: ["CMD", "curl", "-f", "http://127.0.0.1:3000/api/healthz"],
    createUser: [
      "admin",
      "user",
      "create",
      "--username",
      "concord-provider",
      "--email",
      "concord-provider@concord.invalid",
      "--random-password",
      "--random-password-length",
      "64",
    ],
    accessToken: [
      "admin",
      "user",
      "generate-access-token",
      "--username",
      "concord-provider",
      "--token-name",
      "concord-pilot",
      "--raw",
      "--scopes",
      "read:user,write:repository",
    ],
  }),
});

export function providerSecretReferences() {
  return {
    postgresAdmin: "database-admin",
    database: "database",
    forgejoAdmin: "forgejo_admin",
    forgejoProvider: "forgejo_provider",
  };
}

export function createProviderExecutor(
  context,
  { docker, request, application },
) {
  checkContext(context);
  if (
    !docker ||
    typeof docker.execService !== "function" ||
    typeof request !== "function" ||
    typeof application !== "function"
  )
    throw Error("provider_executor_invalid");
  const refs = providerSecretReferences();
  const read = async (name) => {
    const value = await request("read-secret", { name });
    if (value?.present === false) throw Error("secret_missing");
    return secret(typeof value === "string" ? value : value?.value);
  };
  const optional = async (name) => {
    try {
      const value = await read(name);
      await write(name, value);
      return value;
    } catch (error) {
      if (error?.message === "secret_missing") return undefined;
      throw error;
    }
  };
  const write = (name, value) =>
    request("secret", { name, value: secret(value) });
  const priorEffect = (key) =>
    Object.entries(context.effects ?? {}).find(
      ([name]) => name.endsWith(`:${key}`) || name === key,
    );
  const durable = async (key, work, receipt) => {
    if (priorEffect(key)) throw Error("provider_effect_outcome_ambiguous");
    await request("effect", { key, phase: "intent", receipt: null });
    const value = await work();
    await request("effect", { key, phase: "verified", receipt });
    return value;
  };
  return {
    async postgres() {
      const result = await application({
        action: "database-role",
        database: context.database ?? context.identities?.database,
      });
      if (
        !result ||
        result.role !== "concord_app" ||
        result.superuser ||
        result.createdb ||
        result.createrole
      )
        throw Error("provider_database_role_unverified");
      return result;
    },
    async forgejo() {
      let admin = await optional(refs.forgejoAdmin);
      let token = await optional(refs.forgejoProvider);
      if (admin === undefined && token !== undefined)
        throw Error("provider_forgejo_outcome_ambiguous");
      if (admin === undefined) {
        let created;
        try {
          created = await durable(
            "provider:forgejo:user",
            async () => {
              const output = await docker.execService(
                "forgejo",
                providerOperations.forgejo.createUser,
              );
              await write(refs.forgejoAdmin, parseForgejoPassword(output));
              return output;
            },
            { provider: "forgejo", username: "concord-provider" },
          );
        } catch {
          throw Error("provider_forgejo_creation_ambiguous");
        }
        admin = parseForgejoPassword(created);
        await write(refs.forgejoAdmin, admin);
      }
      if (token === undefined) {
        let raw;
        try {
          raw = await durable(
            "provider:forgejo:token",
            async () => {
              const output = await docker.execService(
                "forgejo",
                providerOperations.forgejo.accessToken,
              );
              await write(
                refs.forgejoProvider,
                parseRawSecret(output, "provider_access_token"),
              );
              return output;
            },
            {
              provider: "forgejo",
              username: "concord-provider",
              scopes: ["read:user", "write:repository"],
            },
          );
        } catch {
          throw Error("provider_forgejo_token_ambiguous");
        }
        token = parseRawSecret(raw, "provider_access_token");
        await write(refs.forgejoProvider, token);
      }
      const identity = await application({
        action: "forgejo-identity",
        providerToken: token,
      });
      if (
        !Number.isSafeInteger(identity?.accountId) ||
        identity.accountId < 1 ||
        identity.username !== "concord-provider"
      )
        throw Error("provider_forgejo_identity_unverified");
      return { ...identity, tokenStored: true };
    },
  };
}

function parseRawSecret(value, reason) {
  const result = typeof value === "string" ? value.trim() : "";
  if (
    !result ||
    result.includes("\n") ||
    result.includes("\r") ||
    // oxlint-disable-next-line no-control-regex
    /[\x00-\x1f\x7f]/.test(result)
  )
    throw Error(`${reason}_invalid`);
  return secret(result);
}

export function parseForgejoPassword(output) {
  if (typeof output !== "string")
    throw Error("provider_forgejo_password_invalid");
  const match =
    output.match(/random password\s+['"]?([^\s'"]+)['"]?/i) ??
    output.match(/password\s*[:=]\s*['"]?([^\s'"]+)['"]?/i);
  if (!match) throw Error("provider_forgejo_password_invalid");
  return parseRawSecret(match[1], "provider_forgejo_password");
}

export async function bootstrapProviders(context, executor) {
  checkContext(context);
  if (
    !executor ||
    typeof executor.postgres !== "function" ||
    typeof executor.forgejo !== "function"
  )
    throw Error("provider_executor_invalid");
  return {
    postgres: await executor.postgres(),
    forgejo: await executor.forgejo(),
  };
}

export async function provisionPostgres(context, executor) {
  return bootstrapProviders(context, executor).then((value) => value.postgres);
}
export async function provisionForgejo(context, executor) {
  if (typeof executor === "function") {
    return executor("forgejo", {
      userCommand: providerOperations.forgejo.createUser,
      tokenCommand: providerOperations.forgejo.accessToken,
    });
  }
  return bootstrapProviders(context, executor).then((value) => value.forgejo);
}
