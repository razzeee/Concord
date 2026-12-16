import {
  fetchPinnedExternalUrl,
  fetchSafeExternalUrl,
  parseAllowedPrivateHosts,
  readBoundedText,
} from "@concord/git";
import { z } from "zod";
import pRetry from "p-retry";
import { discoveredAgentModelsSchema } from "@concord/contracts";

const MAX_SKILL_BYTES = 1024 * 1024;
const MAX_MODEL_LIST_BYTES = 4 * 1024 * 1024;
const { id: modelId, name: modelName } =
  discoveredAgentModelsSchema.shape.models.element.shape;
const modelListSchema = z.object({
  data: z.array(z.unknown()).optional().catch(undefined),
  models: z.array(z.unknown()).optional().catch(undefined),
});
const modelEntrySchema = z.object({
  id: z.string().optional().catch(undefined),
  display_name: z.string().optional().catch(undefined),
  name: z.string().optional().catch(undefined),
  model: z.string().optional().catch(undefined),
});

export class UpstreamHttpError extends Error {
  constructor(public readonly status: number) {
    super(`HTTP ${status}`);
  }
}

async function readSuccessfulText(response: Response, maxBytes: number) {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new UpstreamHttpError(response.status);
  }
  return readBoundedText(response, maxBytes);
}

export async function fetchDirectSkill(url: string) {
  const response = await fetchSafeExternalUrl(
    url,
    {
      headers: { Accept: "text/plain, text/markdown, */*" },
      signal: AbortSignal.timeout(15_000),
    },
    { allowHttp: true, allowQuery: true },
  );
  return readSuccessfulText(response, MAX_SKILL_BYTES);
}

export async function fetchGitHubSkillText(url: string, fetchImpl = fetch) {
  const signal = AbortSignal.timeout(15_000);
  return pRetry(
    async () => {
      const response = await fetchImpl(url, {
        headers: {
          Accept: "text/plain, text/markdown",
          "User-Agent": "concord-skills",
        },
        redirect: "error",
        signal,
      });
      return readSuccessfulText(response, MAX_SKILL_BYTES);
    },
    {
      signal,
      retries: 2,
      minTimeout: 250,
      randomize: true,
      shouldRetry: ({ error }) =>
        error instanceof UpstreamHttpError &&
        (error.status === 502 || error.status === 504),
    },
  );
}

export async function fetchModelList(
  url: string,
  headers: HeadersInit,
  timeoutMs: number,
) {
  const allowedPrivateHosts = parseAllowedPrivateHosts(
    process.env.CONCORD_MODEL_DISCOVERY_ALLOWED_PRIVATE_HOSTS,
  );
  allowedPrivateHosts.hostnames.add("host.docker.internal");
  const response = await fetchPinnedExternalUrl(
    url,
    { headers, signal: AbortSignal.timeout(timeoutMs) },
    {
      allowHttp: true,
      allowQuery: true,
      allowedPrivateHosts,
      allowLocalModelEndpoint: true,
    },
  );
  const payload = modelListSchema.parse(
    JSON.parse(await readSuccessfulText(response, MAX_MODEL_LIST_BYTES)),
  );
  const format = payload.data ? "data" : "models";
  const entries = payload[format];
  if (!entries) return null;
  const models = entries.flatMap((entry) => {
    const parsed = modelEntrySchema.safeParse(entry);
    if (!parsed.success) return [];
    const item = parsed.data;
    const id = (
      format === "data" ? item.id : item.id || item.model || item.name
    )?.trim();
    const validId = modelId.safeParse(id);
    if (!validId.success) return [];
    const name = modelName.safeParse(
      (format === "data" ? item.display_name?.trim() : undefined) ||
        item.name?.trim(),
    );
    return [{ id: validId.data, name: name.data ?? validId.data }];
  });
  return { format, models };
}
