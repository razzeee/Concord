import { afterEach, expect, test, vi } from "vitest";
import { fetchModelList } from "./upstream-fetch.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test("requires an allowlist for private models and rejects redirects", async () => {
  const url = "http://192.168.1.15:11434/v1/models";
  const headers = { Authorization: "Bearer model-secret" };
  const fetchImpl = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(
      Response.json({
        data: [
          { id: "local-model", name: "Local model" },
          { id: "fallback", name: "n".repeat(201) },
          { id: "i".repeat(201) },
        ],
      }),
    );
  vi.stubEnv("CONCORD_MODEL_DISCOVERY_ALLOWED_PRIVATE_HOSTS", "");
  await expect(fetchModelList(url, headers, 1000)).rejects.toMatchObject({
    code: "blocked_source_host",
  });
  expect(fetchImpl).not.toHaveBeenCalled();

  vi.stubEnv("CONCORD_MODEL_DISCOVERY_ALLOWED_PRIVATE_HOSTS", "192.168.1.15");
  await expect(fetchModelList(url, headers, 1000)).resolves.toEqual({
    format: "data",
    models: [
      { id: "local-model", name: "Local model" },
      { id: "fallback", name: "fallback" },
    ],
  });
  expect(fetchImpl).toHaveBeenCalledWith(
    url,
    expect.objectContaining({ headers, redirect: "error" }),
  );
});
