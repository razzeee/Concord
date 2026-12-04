import { test } from "node:test";
import assert from "node:assert/strict";
import { usesDatabaseAdmin, applicationTask } from "./application-tool.mjs";

test("database identity and assessment use the bootstrap database authority", () => {
  for (const action of [
    "identity",
    "assess_pg",
    "migrate",
    "database-role",
    "queues",
  ])
    assert.equal(usesDatabaseAdmin(action), true);
  assert.equal(usesDatabaseAdmin("initialize"), false);
  assert.equal(usesDatabaseAdmin("workspace"), false);
});

test("Forgejo ownership comes from the authenticated provider response rather than an assumed first user ID", async () => {
  const result = await applicationTask(
    { action: "forgejo-identity", providerToken: "scoped-test-token" },
    {
      fetch: async (url, options) => {
        assert.equal(url, "http://forgejo:3000/api/v1/user");
        assert.equal(options.headers.authorization, "token scoped-test-token");
        return {
          ok: true,
          json: async () => ({
            id: 42,
            login: "concord-provider",
            is_admin: false,
          }),
        };
      },
    },
  );
  assert.deepEqual(result, { accountId: 42, username: "concord-provider" });
});
