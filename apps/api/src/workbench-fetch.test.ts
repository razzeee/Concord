import { expect, test, vi } from "vitest";
import { fetchPublicPage, webFetch } from "./workbench-fetch.js";

const url = "https://docs.invalid/start";
const publicAddress = { address: "93.184.216.34", family: 4 };
const lookup = async () => [publicAddress];

test("batch disclosure lists the exact URLs and their associated redirects", () => {
  vi.stubEnv("CONCORD_WEB_FETCH_ALLOWED_ORIGINS", "https://docs.invalid");
  try {
    const next = "https://docs.invalid/end?version=5";
    const readme = "https://docs.invalid/readme";
    const requests = [{ url, redirectUrls: [next] }, { url: readme }];
    expect(webFetch.disclosure!({ requests })).toBe(
      `Fetch these 2 URLs together?\n${url}\n  Allowed redirect: ${next}\n${readme}`,
    );
    expect(webFetch.disclosure!({ url, requests })).toBeNull();
    expect(webFetch.disclosure!({ requests: [requests[0]] })).toBeNull();
    expect(
      webFetch.disclosure!({ requests: [...requests, ...requests] }),
    ).toBeNull();
    expect(
      webFetch.disclosure!({
        requests: [{ url }, { url: "https://other.invalid/" }],
      }),
    ).toBeNull();
  } finally {
    vi.unstubAllEnvs();
  }
});

test("an operator can narrow public destinations without allowing credentials or private addresses", async () => {
  vi.stubEnv(
    "CONCORD_WEB_FETCH_ALLOWED_ORIGINS",
    "https://docs.invalid,https://127.0.0.1",
  );
  try {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response("Allowed"));
    for (const blocked of [
      "https://docs.invalid:8443/",
      "https://docs.invalid.other.invalid/",
      "https://user:pass@docs.invalid/",
      "https://127.0.0.1/",
      "http://docs.invalid/",
    ]) {
      expect(
        await fetchPublicPage({ url: blocked }, { lookup, fetchImpl }),
      ).toEqual({ status: "blocked" });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await fetchPublicPage({ url }, { lookup, fetchImpl })).toMatchObject(
      { status: "fetched" },
    );
  } finally {
    vi.unstubAllEnvs();
  }
});

test("a timeout stops a stalled public DNS lookup before dispatch", async () => {
  const controller = new AbortController();
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(controller.signal);
  try {
    const fetchImpl = vi.fn<typeof fetch>();
    const pending = fetchPublicPage(
      { url },
      { lookup: () => new Promise(() => {}), fetchImpl },
    );
    controller.abort();
    expect(await pending).toEqual({ status: "unavailable" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(timeout).toHaveBeenCalledWith(10000);
  } finally {
    timeout.mockRestore();
  }
});

test("a page that times out after a redirect returns no evidence", async () => {
  const controller = new AbortController();
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(controller.signal);
  try {
    const fetchImpl: typeof fetch = async (target, init) => {
      if (String(target) === url)
        return new Response(null, {
          status: 302,
          headers: { location: "/slow" },
        });
      return new Response(
        new ReadableStream({
          start(stream) {
            stream.enqueue(new TextEncoder().encode("partial"));
            init?.signal?.addEventListener("abort", () =>
              stream.error(controller.signal.reason),
            );
            controller.abort();
          },
        }),
        { headers: { "content-type": "text/plain" } },
      );
    };
    expect(await fetchPublicPage({ url }, { lookup, fetchImpl })).toEqual({
      status: "unavailable",
    });
    expect(timeout).toHaveBeenCalledTimes(1);
  } finally {
    timeout.mockRestore();
  }
});

test("reports failures without quoting error bodies, binaries or scripts and bounds streamed text", async () => {
  const read = (response: Response) =>
    fetchPublicPage({ url }, { lookup, fetchImpl: async () => response });
  for (const [code, status] of [
    [429, "rate_limited"],
    [403, "blocked"],
    [500, "unavailable"],
  ] as const) {
    expect(await read(new Response("not evidence", { status: code }))).toEqual({
      status,
    });
  }
  for (const type of [
    "application/octet-stream",
    "text/javascript",
    "application/pdf",
  ]) {
    expect(
      await read(
        new Response("not evidence", { headers: { "content-type": type } }),
      ),
    ).toEqual({ status: "blocked" });
  }
  expect(await read(new Response("file\0bytes"))).toEqual({
    status: "blocked",
  });
  expect(await read(new Response("\u0001".repeat(4000)))).toEqual({
    status: "blocked",
  });
  const page = await read(new Response("A".repeat(200000)));
  expect(page).toMatchObject({
    status: "fetched",
    excerpt: "A".repeat(4000),
    truncated: true,
  });
  expect(
    await read(
      new Response("<script>alert(1)</script>", {
        headers: { "content-type": "text/html" },
      }),
    ),
  ).toEqual({ status: "unavailable", truncated: false });
});

test("cross-origin redirects require the exact disclosed destination and fresh approval", async () => {
  const destination = "https://cdn.invalid/release";
  const args = { url, redirectUrls: [destination] };
  const fetchImpl = vi.fn<typeof fetch>(async (target) =>
    String(target) === url
      ? new Response(null, {
          status: 302,
          headers: { location: destination, "set-cookie": "private=value" },
        })
      : new Response("Release"),
  );
  const transport = { lookup, fetchImpl };
  vi.stubEnv(
    "CONCORD_WEB_FETCH_ALLOWED_ORIGINS",
    "https://docs.invalid,https://cdn.invalid",
  );
  try {
    expect(webFetch.disclosure!(args)).toContain(destination);
    const allowed = vi.fn(async () => true);
    expect(await fetchPublicPage(args, transport, allowed)).toMatchObject({
      status: "fetched",
      finalUrl: destination,
    });
    expect(allowed).toHaveBeenCalledTimes(2);
    const headers = new Headers(fetchImpl.mock.calls[1]![1]?.headers);
    expect(headers.has("authorization")).toBe(false);
    expect(headers.has("cookie")).toBe(false);
    fetchImpl.mockClear();
    expect(await fetchPublicPage({ url }, transport, allowed)).toEqual({
      status: "blocked",
    });
    expect(
      await fetchPublicPage(
        { ...args, redirectUrls: [destination + "?extra=1"] },
        transport,
        allowed,
      ),
    ).toEqual({ status: "blocked" });
    allowed.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await fetchPublicPage(args, transport, allowed)).toEqual({
      status: "blocked",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    vi.stubEnv("CONCORD_WEB_FETCH_ALLOWED_ORIGINS", "https://docs.invalid");
    expect(webFetch.disclosure!(args)).toBeNull();
    expect(await fetchPublicPage(args, transport, allowed)).toEqual({
      status: "blocked",
    });
  } finally {
    vi.unstubAllEnvs();
  }
});

test("follows bounded same-origin HTTPS redirects and pins fresh DNS answers on every hop", async () => {
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockImplementation(async (target) =>
      String(target) === url
        ? new Response(null, { status: 302, headers: { location: "/end" } })
        : new Response("Release 5"),
    );
  const result = await fetchPublicPage({ url }, { lookup, fetchImpl });
  expect(result).toMatchObject({
    status: "fetched",
    finalUrl: "https://docs.invalid/end",
    excerpt: "Release 5",
  });
  for (const address of [
    "127.0.0.1",
    "192.168.0.1",
    "169.254.169.254",
    "::1",
    "fc00::1",
    "fe80::1",
  ]) {
    fetchImpl.mockClear();
    const rebind = vi
      .fn(lookup)
      .mockResolvedValueOnce([publicAddress])
      .mockResolvedValueOnce([
        publicAddress,
        { address, family: address.includes(":") ? 6 : 4 },
      ]);
    expect(
      await fetchPublicPage({ url }, { lookup: rebind, fetchImpl }),
    ).toEqual({ status: "blocked" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  }
  for (const location of [
    "http://docs.invalid/end",
    "https://user:pass@docs.invalid/end",
    "https://other.invalid/",
    "/start",
  ]) {
    fetchImpl
      .mockClear()
      .mockImplementation(
        async () => new Response(null, { status: 307, headers: { location } }),
      );
    expect(await fetchPublicPage({ url }, { lookup, fetchImpl })).toEqual({
      status: "blocked",
    });
    expect(fetchImpl.mock.calls.length).toBe(location === "/start" ? 4 : 1);
  }
});
