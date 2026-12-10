import { expect, test, vi } from "vitest";
import { inviteUserToPenpotTeam } from "./index.js";

const teamId = "8e8cab60-f197-4a7f-acdb-d34afa723182";
const email = "designer@example.com";
test.each([
  [["designer", "admin"], "admin"],
  [["viewer"], "viewer"],
  [["viewer", "designer"], "editor"],
] as const)("adds a %s counterpart once", async (roles, expectedRole) => {
  let joined = false;
  const calls: string[] = [];
  const rpc = vi.fn<typeof fetch>(async (url, options) => {
    const method = String(url).split("/").pop()!;
    calls.push(method);
    const body = JSON.parse(String(options?.body));
    const token = new Headers(options?.headers).get("authorization");
    if (method === "get-profile") return Response.json({ email });
    if (method === "get-team") return Response.json({ id: teamId });
    if (method === "get-teams")
      return Response.json(joined ? [{ id: teamId }] : []);
    if (method === "create-team-invitations") {
      expect(token).toBe("Token owner");
      expect(body).toEqual({ teamId, role: expectedRole, emails: [email] });
      joined = expectedRole !== "viewer";
    } else if (method === "get-team-invitation-token") {
      expect(token).toBe("Token owner");
      return Response.json({ token: "invitation" });
    } else if (method === "verify-token") {
      expect(token).toBe("Token member");
      expect(body).toEqual({ token: "invitation" });
      joined = true;
    } else throw new Error(method);
    return Response.json({});
  });
  const input = {
    baseUrl: "https://penpot.test",
    ownerToken: "owner",
    memberToken: "member",
    email,
    roles: [...roles],
    sources: [
      {
        sourceUrl:
          expectedRole === "admin"
            ? null
            : `https://penpot.test/#/workspace?team-id=${teamId}`,
        fileId: crypto.randomUUID(),
      },
    ],
  };
  await expect(inviteUserToPenpotTeam(input, rpc)).resolves.toBe(true);
  await expect(inviteUserToPenpotTeam(input, rpc)).resolves.toBe(true);
  expect(
    calls.filter((method) => method === "create-team-invitations"),
  ).toHaveLength(1);
  expect(calls.includes("get-team")).toBe(expectedRole === "admin");
  expect(calls.includes("verify-token")).toBe(expectedRole === "viewer");
});

test.each([0, 2])(
  "defers team access with no design sources and %i visible teams",
  async (teamCount) => {
    const rpc = vi.fn<typeof fetch>(async (url) => {
      const method = String(url).split("/").pop();
      if (method === "get-profile") return Response.json({ email });
      if (method === "get-teams")
        return Response.json(
          Array.from({ length: teamCount }, () => ({
            id: crypto.randomUUID(),
          })),
        );
      throw new Error(`Unexpected RPC: ${method}`);
    });

    await expect(
      inviteUserToPenpotTeam(
        {
          baseUrl: "https://penpot.test",
          ownerToken: "owner",
          memberToken: "member",
          email,
          roles: ["designer"],
          sources: [],
        },
        rpc,
      ),
    ).resolves.toBe(false);
    expect(rpc).toHaveBeenCalledTimes(2);
  },
);
