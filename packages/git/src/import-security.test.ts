import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import {
  assertSafeExternalUrl,
  ExternalResponseTooLargeError,
  fetchPinnedExternalUrl,
  fetchSafeExternalUrl,
  ImportSecurityError,
  parseAllowedPrivateHosts,
  readBoundedText,
  validateExternalImportUrl,
} from "./import-security.js";

describe("import URL and SSRF validation", () => {
  it("connects through the validated lookup and preserves the request hostname", async () => {
    const server = createServer((request, response) =>
      response.end(request.headers.host),
    );
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    try {
      const { port } = server.address() as AddressInfo;
      const lookup = vi.fn(async () => [{ address: "127.0.0.1", family: 4 }]);
      const response = await fetchPinnedExternalUrl(
        `http://localhost:${port}/`,
        { signal: AbortSignal.timeout(2_000) },
        { allowHttp: true, allowLocalModelEndpoint: true, lookup },
      );
      expect(await response.text()).toBe(`localhost:${port}`);
      expect(lookup).toHaveBeenCalledExactlyOnceWith("localhost");
      await expect(
        fetchPinnedExternalUrl(
          `http://localhost:${port}/`,
          { signal: AbortSignal.timeout(2_000) },
          {
            allowHttp: true,
            allowLocalModelEndpoint: true,
            lookup: async () => [{ address: "::1", family: 6 }],
          },
        ),
      ).rejects.toThrow("fetch failed");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("matches a private IPv4 address entered in mapped IPv6 form", async () => {
    const url = "https://[::ffff:c0a8:10f]/models";
    await expect(
      assertSafeExternalUrl(url, {
        allowedPrivateHosts: parseAllowedPrivateHosts("::ffff:192.168.1.15"),
      }),
    ).resolves.toMatchObject({ href: url });
  });

  it("matches expanded private IPv6 addresses against canonical URL hosts", async () => {
    const url = "https://[fd00::12]/models";
    await expect(
      assertSafeExternalUrl(url, {
        allowedPrivateHosts: parseAllowedPrivateHosts(
          "fd00:0000:0000:0000:0000:0000:0000:0012",
        ),
      }),
    ).resolves.toMatchObject({ href: url });
  });

  it("stops waiting for DNS when a request is aborted", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>();
    const request = fetchPinnedExternalUrl(
      "https://skills.example/SKILL.md",
      { signal: controller.signal },
      { lookup: () => new Promise(() => {}), fetchImpl },
    );
    controller.abort(new DOMException("Deadline expired", "TimeoutError"));
    await expect(request).rejects.toMatchObject({ name: "TimeoutError" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("only allows localhost model discovery when localhost resolves to loopback", async () => {
    const url = "http://localhost:11434/v1/models";
    const options = { allowHttp: true, allowLocalModelEndpoint: true };
    await expect(
      assertSafeExternalUrl(url, {
        ...options,
        lookup: async () => [{ address: "127.0.0.1", family: 4 }],
      }),
    ).resolves.toMatchObject({ href: url });
    await expect(
      assertSafeExternalUrl(url, {
        ...options,
        lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      }),
    ).rejects.toMatchObject({ code: "blocked_source_host" });
  });

  it("accepts clean HTTPS repository and API URLs", () => {
    const parsed = validateExternalImportUrl(
      "https://github.com/acme/widget.git",
    );
    expect(parsed.href).toBe("https://github.com/acme/widget.git");
  });

  it("rejects non-HTTPS schemes, embedded credentials, query strings, fragments, and control characters", () => {
    const invalid = [
      "http://github.com/acme/widget.git",
      "ssh://git@github.com/acme/widget.git",
      "file:///etc/passwd",
      "git://github.com/acme/widget.git",
      "/tmp/local-repo",
      "https://user:secret@github.com/acme/widget.git",
      "https://token@github.com/acme/widget.git",
      "https://github.com/acme/widget.git?foo=bar",
      "https://github.com/acme/widget.git#main",
      "https://github.com/acme/widget.git\n",
      "https://github.com/acme\\widget.git",
    ];
    for (const url of invalid) {
      expect(() => validateExternalImportUrl(url), url).toThrow(
        ImportSecurityError,
      );
    }
  });

  it("allows query strings only when allowQuery is explicitly enabled (for paginated API calls)", () => {
    const parsed = validateExternalImportUrl(
      "https://api.github.com/repos/acme/widget/issues?state=all&per_page=100",
      { allowQuery: true },
    );
    expect(parsed.searchParams.get("state")).toBe("all");
  });

  it("unconditionally blocks loopback, link-local, metadata, and internal Compose hostnames", async () => {
    const blocked = [
      "https://localhost/acme/repo.git",
      "https://127.0.0.1/acme/repo.git",
      "https://127.0.0.2/acme/repo.git",
      "https://[::1]/acme/repo.git",
      "https://169.254.169.254/latest/meta-data",
      "https://[fe80::1]/repo.git",
      "https://forgejo/owner/repo.git",
      "https://api/health",
      "https://postgres/db",
      "https://runner/repositories",
      "https://worker/health",
      "https://penpot-backend/api",
    ];
    const allowedPrivateHosts = parseAllowedPrivateHosts(
      "localhost,127.0.0.1,169.254.169.254,forgejo,10.0.0.0/8",
    );
    for (const url of blocked) {
      await expect(
        assertSafeExternalUrl(url, {
          allowedPrivateHosts,
          lookup: async () => [{ address: "93.184.216.34", family: 4 }],
        }),
      ).rejects.toThrow(ImportSecurityError);
    }
  });

  it("blocks private RFC 1918, CGNAT, and IPv6 ULA addresses by default", async () => {
    const privateIps = [
      "10.1.2.3",
      "172.16.5.4",
      "192.168.1.20",
      "100.64.1.1",
      "fd12:3456::1",
      "::ffff:10.0.0.1",
    ];
    for (const ip of privateIps) {
      await expect(
        assertSafeExternalUrl("https://git.corp.example/acme/app.git", {
          lookup: async () => [
            { address: ip, family: ip.includes(":") ? 6 : 4 },
          ],
        }),
      ).rejects.toThrow(ImportSecurityError);
    }
  });

  it("permits private RFC 1918 hosts when explicitly opted in via allowlist, while still blocking metadata/loopback", async () => {
    const allowlist = parseAllowedPrivateHosts(
      "git.corp.example, 10.20.0.0/16",
    );
    await expect(
      assertSafeExternalUrl("https://git.corp.example/acme/app.git", {
        allowedPrivateHosts: allowlist,
        lookup: async () => [{ address: "10.20.1.5", family: 4 }],
      }),
    ).resolves.toBeInstanceOf(URL);

    await expect(
      assertSafeExternalUrl("https://git.corp.example/acme/app.git", {
        allowedPrivateHosts: allowlist,
        lookup: async () => [{ address: "169.254.169.254", family: 4 }],
      }),
    ).rejects.toThrow(ImportSecurityError);

    await expect(
      assertSafeExternalUrl("https://git.corp.example/acme/app.git", {
        allowedPrivateHosts: allowlist,
        lookup: async () => [{ address: "127.0.0.1", family: 4 }],
      }),
    ).rejects.toThrow(ImportSecurityError);
  });

  it("validates each redirect and does not restore credentials after leaving the origin", async () => {
    const urls = [
      "https://93.184.216.34/skill",
      "https://93.184.216.35/skill",
      "https://93.184.216.34/final",
    ];
    const credentials: Array<string | null> = [];
    const response = await fetchSafeExternalUrl(
      urls[0]!,
      { headers: { "private-token": "token" } },
      {
        fetchImpl: async (url, init) => {
          expect(init?.redirect).toBe("manual");
          credentials.push(new Headers(init?.headers).get("private-token"));
          const next = urls[urls.indexOf(String(url)) + 1];
          return next
            ? new Response(null, { status: 302, headers: { location: next } })
            : new Response("skill");
        },
      },
    );
    expect(await response.text()).toBe("skill");
    expect(credentials).toEqual(["token", null, null]);
  });

  it("rejects an unsafe redirect before dispatching another request", async () => {
    let calls = 0;
    await expect(
      fetchSafeExternalUrl(
        "https://93.184.216.34/skill",
        {},
        {
          fetchImpl: async () => {
            calls++;
            return new Response(null, {
              status: 302,
              headers: { location: "https://127.0.0.1/skill" },
            });
          },
        },
      ),
    ).rejects.toMatchObject({ code: "blocked_source_host" });
    expect(calls).toBe(1);
  });

  it("bounds streamed response bytes even without a content-length header", async () => {
    await expect(readBoundedText(new Response("éé"), 3)).rejects.toBeInstanceOf(
      ExternalResponseTooLargeError,
    );
  });

  it("rejects a declared response size over the byte limit", async () => {
    const response = new Response("skill", {
      headers: { "content-length": "5" },
    });
    await expect(readBoundedText(response, 4)).rejects.toBeInstanceOf(
      ExternalResponseTooLargeError,
    );
    expect(response.bodyUsed).toBe(true);
  });

  it("strips the UTF-8 BOM like Response.text()", async () => {
    await expect(readBoundedText(new Response("\uFEFFskill"), 8)).resolves.toBe(
      "skill",
    );
  });
});
