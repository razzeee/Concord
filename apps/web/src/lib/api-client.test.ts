import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { concordFetch } from "./api-client";

const server = setupServer();
const story = "https://concord.test/api/public/stories/example";
const screenshot = "https://concord.test/private/screenshot";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

test.each([
  ["text/html", "<h1>Checkout</h1>"],
  ["text/plain", "Paid"],
])("the web client returns %s without JSON decoding", async (type, body) => {
  server.use(
    http.get(
      story,
      () =>
        new HttpResponse(body, {
          headers: { "content-type": `${type}; charset=utf-8` },
        }),
    ),
  );
  expect(await concordFetch<string>(story)).toBe(body);
});

test("the web client returns protected PNG bytes without JSON decoding", async () => {
  const bytes = Uint8Array.from([137, 80, 78, 71]);
  server.use(
    http.get(
      screenshot,
      () =>
        new HttpResponse(bytes, { headers: { "content-type": "image/png" } }),
    ),
  );
  const image = await concordFetch<Blob>(screenshot);
  expect(image.type).toBe("image/png");
  expect(new Uint8Array(await image.arrayBuffer())).toEqual(bytes);
});

test("the web client preserves the request ID on access errors", async () => {
  server.use(
    http.get(screenshot, () =>
      HttpResponse.json(
        {
          error: {
            code: "forbidden",
            message: "Access denied",
            requestId: "request-42",
          },
        },
        { status: 403 },
      ),
    ),
  );
  await expect(concordFetch(screenshot)).rejects.toMatchObject({
    code: "forbidden",
    status: 403,
    requestId: "request-42",
    message: "Access denied",
  });
});
