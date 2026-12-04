import { describe, expect, it } from "vitest";
import { createGitLabProvider } from "./gitlab.js";

const gitlabUrl = process.env.GITLAB_TEST_URL;
const gitlabToken = process.env.GITLAB_TEST_TOKEN;

describe.skipIf(!gitlabUrl || !gitlabToken)(
  "GitLab live integration (opt-in)",
  () => {
    it("authenticates against a live self-hosted GitLab instance and lists member projects", async () => {
      const provider = createGitLabProvider(gitlabUrl!, gitlabToken!);
      const account = await provider.testConnection();
      expect(account.id).toBeGreaterThan(0);
      expect(account.username.length).toBeGreaterThan(0);

      const repos = await provider.listRepositories();
      expect(Array.isArray(repos)).toBe(true);
    });
  },
);
