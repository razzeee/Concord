import { afterEach, expect, test, vi } from "vitest";
import { fetchGitHubSkillText, fetchModelList } from "./upstream-fetch.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test("GitHub skill reads share one deadline across gateway retries", async () => {
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockResolvedValueOnce(new Response("Instructions"));
  await expect(
    fetchGitHubSkillText(
      "https://raw.githubusercontent.com/owner/repo/main/SKILL.md",
      fetchImpl,
    ),
  ).resolves.toBe("Instructions");
  expect(fetchImpl.mock.calls[1]?.[1]?.signal).toBe(
    fetchImpl.mock.calls[0]?.[1]?.signal,
  );
});

test.each([403, 404, 429])(
  "GitHub skill reads stop on HTTP %i",
  async (status) => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status }));
    await expect(
      fetchGitHubSkillText(
        "https://raw.githubusercontent.com/owner/repo/main/SKILL.md",
        fetchImpl,
      ),
    ).rejects.toMatchObject({ status });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  },
);

test("requires an allowlist for private models and rejects redirects", async () => {
  const url = "http://192.168.1.15:11434/v1/models";
  const headers = { Authorization: "Bearer model-secret" };
  const fetchImpl = vi.spyOn(globalThis, "fetch").mockResolvedValue(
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
