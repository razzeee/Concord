import { z } from "zod";
import { commitShaSchema, type CommitStatus, type createDeliveryIssueSchema } from "@concord/contracts";

const state = z.enum(["success", "failure", "error", "pending", "warning"]);
const combinedStatus = z.object({
  sha: z.string(), state: z.string(), total_count: z.number().int().nonnegative(),
  statuses: z.array(z.object({ status: z.string() })).nullable(),
});
const pullRequestFiles = z.array(z.object({
  filename: z.string().min(1).optional(),
  status: z.string().optional(),
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
}));
const diffFileStatusMap: Record<string, string> = {
  added: "A", deleted: "D", removed: "D", modified: "M", changed: "M", renamed: "R",
};
const MAX_PR_DIFF_BYTES = 1_000_000;

async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return (await res.text()).slice(0, maxBytes);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let remaining = maxBytes;
  let out = "";
  try {
    while (remaining > 0) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      if (value.byteLength <= remaining) {
        out += decoder.decode(value, { stream: true });
        remaining -= value.byteLength;
      } else {
        out += decoder.decode(value.subarray(0, remaining), { stream: false });
        remaining = 0;
        await reader.cancel();
        break;
      }
    }
    if (remaining > 0) out += decoder.decode();
    return out;
  } finally {
    reader.releaseLock();
  }
}

export class DeliveryError extends Error {
  constructor(public statusCode: number, public errorCode: string, message: string) { super(message); }
}

export function forgejoDelivery(base: string, fullName: string, token: string) {
  const parts = fullName.split("/");
  if (parts.length !== 2 || parts.some(part => !part || part === "." || part === "..")) {
    throw new DeliveryError(502, "forgejo_unavailable", "Invalid Forgejo repository");
  }
  const path = `${base.replace(/\/+$/, "")}/api/v1/repos/${parts.map(encodeURIComponent).join("/")}`;
  const get = (suffix: string, accept = "application/json") => fetch(`${path}/${suffix}`, {
    headers: { Authorization: `token ${token}`, Accept: accept },
    redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  return {
    get,
    async pullRequestDiff(prNumber: number) {
      try {
        const [diffRes, filesRes] = await Promise.all([
          get(`pulls/${prNumber}.diff`, "text/plain"),
          get(`pulls/${prNumber}/files?limit=100`),
        ]);
        if (diffRes.status === 404 || filesRes.status === 404) {
          throw new DeliveryError(404, "pull_request_not_found", `Pull request #${prNumber} was not found.`);
        }
        if (!diffRes.ok) {
          throw new DeliveryError(502, "forgejo_unavailable", "Could not load pull request diff from Forgejo.");
        }
        const diff = await readBoundedText(diffRes, MAX_PR_DIFF_BYTES);
        const parsedFiles = filesRes.ok ? pullRequestFiles.safeParse(await filesRes.json()) : null;
        const changedFiles = (parsedFiles?.success ? parsedFiles.data : [])
          .filter((f): f is { filename: string; status?: string; additions?: number; deletions?: number } => Boolean(f.filename))
          .map((f) => ({
            path: f.filename,
            status: diffFileStatusMap[(f.status ?? "").toLowerCase()] ?? "M",
            additions: f.additions ?? 0,
            deletions: f.deletions ?? 0,
          }));
        return { pullRequestNumber: prNumber, diff, changedFiles };
      } catch (error) {
        if (error instanceof DeliveryError) throw error;
        throw new DeliveryError(502, "forgejo_unavailable", "Could not load pull request diff from Forgejo.");
      }
    },
    async commitStatus(sha: string | null): Promise<CommitStatus> {
      if (!commitShaSchema.safeParse(sha).success) return "unknown";
      try {
        const res = await get(`commits/${sha}/status?limit=50`);
        if (!res.ok) return "unavailable";
        const parsed = combinedStatus.safeParse(await res.json());
        if (!parsed.success) return "unknown";
        const body = parsed.data;
        const checks = body.statuses ?? [];
        const count = res.headers.get("x-total-count");
        const partial = res.headers.get("link")?.includes('rel="next"') || (count === null ? checks.length >= 50 : Number(count) !== checks.length);
        if (partial || body.total_count !== checks.length) return "unknown";
        // Forgejo returns a zero-valued CombinedStatus, including an empty SHA, for no checks.
        if (!checks.length && (body.sha === sha || body.sha === "")) return "none";
        if (body.sha !== sha || !checks.length) return "unknown";
        const aggregate = state.safeParse(body.state);
        if (!aggregate.success || checks.some(check => !state.safeParse(check.status).success)) return "unknown";
        if (aggregate.data === "success" && checks.some(check => check.status !== "success")) return "unknown";
        return aggregate.data;
      } catch {
        return "unavailable";
      }
    },
    async resolveTarget(target: z.infer<typeof createDeliveryIssueSchema>["target"]) {
      try {
        const res = await get("commit" in target ? `git/commits/${target.commit}` : `tags/${encodeURIComponent(target.tag)}`);
        if (res.status === 404) throw new DeliveryError(404, "not_found", "Commit or release tag not found in the application repository");
        if (!res.ok) throw new Error();
        const data: unknown = await res.json();
        if ("commit" in target) {
          const commit = z.object({ sha: commitShaSchema }).parse(data);
          if (commit.sha === target.commit) return commit.sha;
        } else {
          const tag = z.object({ name: z.string(), commit: z.object({ sha: commitShaSchema }) }).parse(data);
          if (tag.name === target.tag) return tag.commit.sha;
        }
      } catch (error) {
        if (error instanceof DeliveryError) throw error;
      }
      throw new DeliveryError(502, "forgejo_unavailable", "Forgejo could not verify the revision");
    },
  };
}
