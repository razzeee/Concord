export class ApiError extends Error {
  constructor(
    message: string,
    public code: string | undefined,
    public status: number,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(path, { ...init, credentials: "include", headers });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: { code?: string; message?: string };
    } | null;
    throw new ApiError(
      body?.error?.message ?? `Request failed with status ${response.status}`,
      body?.error?.code,
      response.status,
    );
  }
  return response.status === 204 ? (undefined as T) : (response.json() as Promise<T>);
}

/**
 * Orval custom fetch mutator matching Concord's cookie-authenticated API conventions.
 */
export function concordFetch<T>(url: string, options?: RequestInit): Promise<T> {
  return api<T>(url, options);
}
