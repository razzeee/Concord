export interface BridgeConfig {
  url: string;
  workspaceId: string;
  token: string;
}

export type ParseConfigResult =
  | { kind: "config"; config: BridgeConfig }
  | { kind: "help"; message: string }
  | { kind: "version"; message: string }
  | { kind: "error"; message: string };

export const BRIDGE_NAME = "concord-acp";
export const BRIDGE_VERSION = "0.0.0";

const USAGE = `Usage: concord-acp [options]

Connect an ACP v1 client to a Concord workspace over stdio.

Options:
  --url <url>                Concord base URL (or CONCORD_URL)
  --workspace-id <id>        Concord workspace ID (or CONCORD_WORKSPACE_ID)
  --token <token>            Workspace Access Token (or CONCORD_TOKEN)
  -h, --help                 Show this help message
  -v, --version              Show version
`;

function normalizeBaseUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const local =
      parsed.hostname === "localhost" ||
      parsed.hostname === "[::1]" ||
      /^127\.\d+\.\d+\.\d+$/.test(parsed.hostname);
    if (
      parsed.protocol !== "https:" &&
      !(local && parsed.protocol === "http:")
    ) {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

export function parseBridgeConfig(
  argv: readonly string[],
  env: Record<string, string | undefined>,
): ParseConfigResult {
  let url = env.CONCORD_URL;
  let workspaceId = env.CONCORD_WORKSPACE_ID;
  let token = env.CONCORD_TOKEN;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      return { kind: "help", message: USAGE };
    }
    if (arg === "-v" || arg === "--version") {
      return { kind: "version", message: `${BRIDGE_NAME} ${BRIDGE_VERSION}\n` };
    }

    const eqIndex = arg.indexOf("=");
    const flag = eqIndex >= 0 ? arg.slice(0, eqIndex) : arg;
    const inlineValue = eqIndex >= 0 ? arg.slice(eqIndex + 1) : undefined;

    const readValue = (): string | null => {
      if (inlineValue !== undefined) return inlineValue;
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) return null;
      i += 1;
      return next;
    };

    if (flag === "--url" || flag === "--concord-url") {
      const value = readValue();
      if (value === null) {
        return { kind: "error", message: `Missing value for ${flag}` };
      }
      url = value;
    } else if (flag === "--workspace-id" || flag === "--workspace") {
      const value = readValue();
      if (value === null) {
        return { kind: "error", message: `Missing value for ${flag}` };
      }
      workspaceId = value;
    } else if (flag === "--token" || flag === "--concord-token") {
      const value = readValue();
      if (value === null) {
        return { kind: "error", message: `Missing value for ${flag}` };
      }
      token = value;
    } else {
      return {
        kind: "error",
        message: `Unknown argument: ${arg}\n\n${USAGE}`,
      };
    }
  }

  const missing: string[] = [];
  if (!url?.trim()) missing.push("CONCORD_URL (--url)");
  if (!workspaceId?.trim())
    missing.push("CONCORD_WORKSPACE_ID (--workspace-id)");
  if (!token?.trim()) missing.push("CONCORD_TOKEN (--token)");

  if (missing.length > 0) {
    return {
      kind: "error",
      message: `Missing required configuration: ${missing.join(", ")}`,
    };
  }

  const normalizedUrl = normalizeBaseUrl(url!);
  if (!normalizedUrl) {
    return {
      kind: "error",
      message: "Invalid CONCORD_URL: use HTTPS, or HTTP on loopback.",
    };
  }

  return {
    kind: "config",
    config: {
      url: normalizedUrl,
      workspaceId: workspaceId!.trim(),
      token: token!.trim(),
    },
  };
}
