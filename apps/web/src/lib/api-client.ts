export class ApiError extends Error {
  constructor(
    message: string,
    public code: string | undefined,
    public status: number,
    public requestId?: string,
  ) {
    super(message);
  }
}

export type ErrorType<_Response> = ApiError;

export function isAuthoringReadinessError(error: ApiError) {
  return (
    error.status === 401 ||
    error.status === 403 ||
    [
      "not_found",
      "workspace_not_found",
      "context_not_synchronized",
      "context_repository_not_ready",
      "forge_review_unavailable",
      "import_already_running",
    ].includes(error.code ?? "")
  );
}

export function isNotIndexedError(error: unknown) {
  return (
    error instanceof ApiError &&
    (error.code === "context_not_indexed" ||
      error.code === "application_not_indexed")
  );
}

export async function concordFetch<T>(
  path: string,
  {
    onHeaders,
    ...init
  }: RequestInit & { onHeaders?: (headers: Headers) => void } = {},
): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(path, {
    ...init,
    credentials: "include",
    headers,
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: { code?: string; message?: string; requestId?: string };
    } | null;
    throw new ApiError(
      body?.error?.message ?? `Request failed with status ${response.status}`,
      body?.error?.code,
      response.status,
      body?.error?.requestId,
    );
  }
  onHeaders?.(response.headers);
  if (response.status === 204) return undefined as T;
  const mediaType = response.headers.get("content-type")?.split(";")[0];
  if (mediaType === "application/x-ndjson") return response as T;
  if (mediaType === "text/html" || mediaType === "text/plain")
    return response.text() as Promise<T>;
  if (mediaType === "image/png" || mediaType === "application/octet-stream")
    return response.blob() as Promise<T>;
  return response.json() as Promise<T>;
}
