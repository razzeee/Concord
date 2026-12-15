import type { FastifyServerOptions } from "fastify";

// Fastify accepts percent-encoded static path segments. Match their raw spelling too.
function sensitivePath(path: string) {
  return new RegExp(
    [...path]
      .map(
        (character) =>
          `(?:${character}|%${character.charCodeAt(0).toString(16)})`,
      )
      .join("") + "[^\\s\"'<>]*",
    "gi",
  );
}
const penpotCallback = sensitivePath("/api/webhooks/penpot");
const oidcCallback = sensitivePath("/api/auth/oidc/callback");
const githubCallback = sensitivePath("/api/auth/github/callback");
function redactCallback(value: string) {
  return value
    .replace(penpotCallback, "/api/webhooks/penpot/[redacted]")
    .replace(oidcCallback, "/api/auth/oidc/callback")
    .replace(githubCallback, "/api/auth/github/callback");
}

export function apiLogger(
  logger: FastifyServerOptions["logger"] = true,
): NonNullable<FastifyServerOptions["logger"]> {
  if (logger === false) return false;
  return {
    ...(typeof logger === "object" ? logger : {}),
    serializers: {
      req(request) {
        return {
          method: request.method,
          url: redactCallback(request.url ?? ""),
          host: request.host,
          remoteAddress: request.ip,
          ...(request.socket?.remotePort !== undefined
            ? { remotePort: request.socket.remotePort }
            : {}),
        };
      },
      // Do not serialize attached request/raw/cause objects, which may contain the bearer URL.
      err(error) {
        return {
          type: error.name,
          message: redactCallback(String(error.message ?? "Request failed")),
          stack: redactCallback(String(error.stack ?? "")),
          statusCode: error.statusCode,
          code: error.code,
        };
      },
    },
    hooks: {
      logMethod(args, method) {
        const error =
          args[0] instanceof Error
            ? args[0]
            : args[0] && typeof args[0] === "object" && "err" in args[0]
              ? args[0].err
              : null;
        if (
          args[1] === undefined &&
          error &&
          typeof error === "object" &&
          "message" in error
        )
          args[1] = redactCallback(String(error.message));
        if (typeof args[0] === "string") args[0] = redactCallback(args[0]);
        if (typeof args[1] === "string") args[1] = redactCallback(args[1]);
        method.apply(this, args);
      },
    },
  };
}
