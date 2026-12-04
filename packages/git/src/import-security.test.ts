import { describe, expect, it } from "vitest";
import {
  assertSafeExternalUrl,
  ImportSecurityError,
  parseAllowedPrivateHosts,
  validateExternalImportUrl,
} from "./import-security.js";

describe("import URL and SSRF validation", () => {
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

    // Even for an allowlisted hostname, DNS resolving to loopback or cloud metadata must be rejected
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
});
