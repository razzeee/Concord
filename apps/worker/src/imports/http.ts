import { omitUndefined } from "@concord/contracts";
import {
  ExternalResponseTooLargeError,
  fetchPinnedExternalUrl,
  getEnvAllowedPrivateHosts,
  ImportSecurityError,
  parseRetryAt,
  readBoundedText,
} from "@concord/git";
import {
  StoryImportProviderError,
  type ProviderFetchOptions,
} from "./types.js";

export const DEFAULT_MAX_ISSUES = 5_000;
const MAX_BACKOFF_MS = 60_000;
const CANCEL_POLL_MS = 5_000;
const DEFAULT_BUDGET_MS = 10 * 60 * 1_000;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_ISSUE_PAGE_BYTES = 32 * 1024 * 1024;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface RateLimitedFetcher {
  fetchJson: (
    url: string,
    init?: RequestInit,
  ) => Promise<{ status: number; headers: Headers; body: unknown }>;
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
        const now = Date.now();
        const retryAt = parseRetryAt(response.headers, now);
        const delayMs = retryAt
          ? Math.max(0, retryAt.getTime() - now)
          : Math.min(MAX_BACKOFF_MS, 2_000 * Math.pow(2, attempt - 1));
        if (now - startedAt + delayMs > budgetMs || attempt > 10) {
          throw new StoryImportProviderError(
            "rate_limited",
            "External issue tracker rate limit exceeded",
          );
        }
        const resumeAt = now + delayMs;
        let remaining = delayMs;
        while (options.isCancelled && remaining > CANCEL_POLL_MS) {
          await sleep(CANCEL_POLL_MS);
          await checkCancelled();
          remaining = Math.min(
            remaining - CANCEL_POLL_MS,
            resumeAt - Date.now(),
          );
        }
        if (remaining > 0) await sleep(remaining);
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

  return { fetchJson };
}

export { parseNextLink } from "@concord/git";
