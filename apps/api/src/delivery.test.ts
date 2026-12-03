import { afterEach, expect, test, vi } from "vitest";
import { forgejoDelivery } from "./delivery.js";

const head = "b".repeat(40);
const forge = forgejoDelivery("https://forge.example", "team/app", "test-token");
const success = { sha: head, state: "success", total_count: 1, statuses: [{ status: "success" }] };
afterEach(() => vi.unstubAllGlobals());

test.each([
  [success, "success"],
  [{ ...success, sha: "a".repeat(40) }, "unknown"],
  [{ ...success, statuses: [{ status: "pending" }] }, "unknown"],
  [{ ...success, statuses: [{ status: "unexpected" }] }, "unknown"],
  [{ ...success, total_count: 2 }, "unknown"],
  [{ sha: "", state: "", total_count: 0, statuses: null }, "none"],
  [{}, "unknown"],
] as const)("reads the combined commit status for the listed head: %j", async (body, expected) => {
  const fetch = vi.fn().mockResolvedValue(Response.json(body));
  vi.stubGlobal("fetch", fetch);
  expect(await forge.commitStatus(head)).toBe(expected);
  expect(fetch).toHaveBeenCalledWith(`https://forge.example/api/v1/repos/team/app/commits/${head}/status?limit=50`, expect.objectContaining({ redirect: "error" }));
});

test("distinguishes a missing head, a failed request and a partial page of successful checks", async () => {
  const fetch = vi.fn()
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json(success, { headers: { "x-total-count": "51" } }));
  vi.stubGlobal("fetch", fetch);
  expect(await forge.commitStatus(null)).toBe("unknown");
  expect(fetch).not.toHaveBeenCalled();
  expect(await forge.commitStatus(head)).toBe("unavailable");
  expect(await forge.commitStatus(head)).toBe("unavailable");
  expect(await forge.commitStatus(head)).toBe("unknown");
});
