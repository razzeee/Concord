import { afterEach, expect, test, vi } from "vitest";
import { concordFetch } from "./api-client";

afterEach(() => vi.unstubAllGlobals());

test("the web client returns protected PNG bytes without JSON decoding", async () => {
  const bytes = Uint8Array.from([137, 80, 78, 71]);
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        new Response(bytes, { headers: { "content-type": "image/png" } }),
      ),
  );
  const image = await concordFetch<Blob>("/private/screenshot");
  expect(image.type).toBe("image/png");
  expect(new Uint8Array(await image.arrayBuffer())).toEqual(bytes);
});
