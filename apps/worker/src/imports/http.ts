import { omitUndefined } from "@concord/contracts";
import {
  ExternalResponseTooLargeError,
  fetchPinnedExternalUrl,
  getEnvAllowedPrivateHosts,
  ImportSecurityError,
  readBoundedText,
} from "@concord/git";
import {
  StoryImportProviderError,
  type ProviderFetchOptions,
} from "./types.js";

export const DEFAULT_MAX_ISSUES = 5_000;
const MAX_SINGLE_PAUSE_MS = 60_000;
const DEFAULT_BUDGET_MS = 10 * 60 * 1_000;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_ISSUE_PAGE_BYTES = 32 * 1024 * 1024;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryDelayMs(headers: Headers): number | null {
  const retryAfter = headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1_000, MAX_SINGLE_PAUSE_MS);
    }
    const dateMs = Date.parse(retryAfter);
    if (Number.isFinite(dateMs)) {
      return Math.min(Math.max(0, dateMs - Date.now()), MAX_SINGLE_PAUSE_MS);
    }
  }
  const reset =
    headers.get("x-ratelimit-reset") ?? headers.get("ratelimit-reset");
  if (reset) {
    const num = Number(reset);
    if (Number.isFinite(num) && num > 0) {
      const targetMs = num > 1_000_000_000_000 ? num : num * 1_000;
      return Math.min(Math.max(0, targetMs - Date.now()), MAX_SINGLE_PAUSE_MS);
    }
    const dateMs = Date.parse(reset);
    if (Number.isFinite(dateMs)) {
      return Math.min(Math.max(0, dateMs - Date.now()), MAX_SINGLE_PAUSE_MS);
    }
  }
  return null;
}

export interface RateLimitedFetcher {
  fetchJson: (
    url: string,
    init?: RequestInit,
  ) => Promise<{ status: number; headers: Headers; body: unknown }>;
  checkCancelled: () => Promise<void>;
}

export function createRateLimitedFetcher(
  baseUrl: string,
  options: ProviderFetchOptions = {},
): RateLimitedFetcher {
  const origin = new URL(baseUrl).origin;
  const sleep = options.sleep ?? defaultSleep;
  const startedAt = Date.now();
  const budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;
  const allowedPrivateHosts = getEnvAllowedPrivateHosts();

  const checkCancelled = async () => {
    if (options.isCancelled && (await options.isCancelled())) {
      throw new StoryImportProviderError(
        "import_cancelled",
        "Import was cancelled",
      );
    }
  };

  const fetchJson = async (url: string, init: RequestInit = {}) => {
    await checkCancelled();
    try {
      if (new URL(url).origin !== origin) {
        throw new ImportSecurityError(
          "blocked_source_host",
          "External issue tracker returned a URL outside its configured origin",
        );
      }
    } catch (error) {
      if (error instanceof ImportSecurityError) {
        throw new StoryImportProviderError(error.code, error.message);
      }
      throw new StoryImportProviderError(
        "invalid_source_url",
        "Invalid external API URL",
      );
    }

    let attempt = 0;
    while (true) {
      await checkCancelled();
      if (Date.now() - startedAt > budgetMs) {
        throw new StoryImportProviderError(
          "rate_limited",
          "Story import rate-limit budget exceeded",
        );
      }
      let response: Response;
      try {
        response = await fetchPinnedExternalUrl(
          url,
          { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
          omitUndefined({
            allowQuery: true,
            allowedPrivateHosts,
            fetchImpl: options.fetchImpl,
            lookup: options.lookup,
          }),
        );
      } catch (error) {
        if (error instanceof StoryImportProviderError) throw error;
        if (error instanceof ImportSecurityError) {
          throw new StoryImportProviderError(error.code, error.message);
        }
        throw new StoryImportProviderError(
          "provider_unavailable",
          "External issue tracker could not be reached",
        );
      }

      if (
        response.status === 429 ||
        (response.status === 403 &&
          (response.headers.get("retry-after") !== null ||
            response.headers.get("x-ratelimit-remaining") === "0"))
      ) {
        await response.body?.cancel().catch(() => {});
        attempt += 1;
        const parsedDelay = parseRetryDelayMs(response.headers);
        const delayMs =
          parsedDelay !== null
            ? parsedDelay
            : Math.min(2_000 * Math.pow(2, attempt - 1), MAX_SINGLE_PAUSE_MS);
        if (Date.now() - startedAt + delayMs > budgetMs || attempt > 10) {
          throw new StoryImportProviderError(
            "rate_limited",
            "External issue tracker rate limit exceeded",
          );
        }
        await sleep(delayMs);
        continue;
      }

      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => {});
        throw new StoryImportProviderError(
          "provider_auth_failed",
          "Authentication with external issue tracker failed",
        );
      }
      if (response.status === 404) {
        await response.body?.cancel().catch(() => {});
        throw new StoryImportProviderError(
          "provider_not_found",
          "Requested external project or repository was not found",
        );
      }

      let body: unknown = null;
      let text: string;
      try {
        text = await readBoundedText(response, MAX_ISSUE_PAGE_BYTES);
      } catch (error) {
        throw new StoryImportProviderError(
          "provider_unavailable",
          error instanceof ExternalResponseTooLargeError
            ? error.message
            : "External issue tracker response could not be read",
        );
      }
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          body = text;
        }
      }
      return { status: response.status, headers: response.headers, body };
    }
  };

  return { fetchJson, checkCancelled };
}

export function parseNextLink(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"/i.exec(part.trim());
    if (match?.[1]) return match[1];
  }
  return null;
}
