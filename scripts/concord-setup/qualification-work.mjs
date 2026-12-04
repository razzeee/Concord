import { digest } from "./plan.mjs";
import { readProtectedJson } from "../../tests/fixtures/concord-pilot.mjs";

export async function operatorWork(runId, previous, request) {
  const slug = `qualification-${runId}`;
  if (!previous) {
    const created = await request("/api/workspaces", "POST", {
      name: "Operator qualification work",
      slug,
      capabilities: ["core"],
    });
    if (!created?.id) throw Error("qualification_operator_work_missing");
  }
  const rows = await request("/api/workspaces");
  const matches = rows.filter((r) => r.slug === slug);
  if (matches.length !== 1 || matches[0].role !== "admin")
    throw Error("qualification_operator_work_admin");
  const row = matches[0];
  let repos;
  for (let i = 0; i < 90; i++) {
    repos = await request(`/api/workspaces/${row.id}/repositories`);
    if (
      repos.length === 2 &&
      repos.every((r) => r.status === "current" && r.revision)
    ) {
      const pending = {
        code: "application_not_indexed",
        artifacts: "context_not_indexed",
      };
      const statuses = await Promise.all(
        ["code", "artifacts"].map(async (k) => {
          try {
            return await request(`/api/workspaces/${row.id}/${k}`);
          } catch (error) {
            if (error.status === 409 && error.code === pending[k])
              return { indexStatus: "pending" };
            throw error;
          }
        }),
      );
      if (statuses.every((r) => r.indexStatus === "current")) break;
    }
    if (i === 89) throw Error("qualification_operator_work_unsettled");
    await new Promise((r) => setTimeout(r, 1000));
  }
  const value = {
    workspace: Object.fromEntries(
      ["id", "name", "slug", "role", "capabilities", "createdAt"].map((k) => [
        k,
        row[k],
      ]),
    ),
    repositories: repos
      .map((r) => ({ id: r.id, revision: r.revision }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
  const result = {
    workspaceId: row.id,
    identity: value,
    dataHash: digest(value),
  };
  if (previous && digest(result) !== digest(previous))
    throw Error("qualification_operator_work_changed");
  return result;
}
export async function operatorWorkOnGuest(runId, previous) {
  const origin = "http://127.0.0.1:14180";
  const credentials = await readProtectedJson(
    "/etc/concord/deployments/concord-pilot/credentials/administrator",
  );
  const request = createOperatorRequest(origin);
  await request("/api/auth/login", "POST", credentials);
  return operatorWork(runId, previous, request);
}
export function createOperatorRequest(origin) {
  let cookie = "";
  const request = async (path, method = "GET", body) => {
    const response = await fetch(origin + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        origin,
        "content-type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const received = response.headers.getSetCookie();
    if (received.length)
      cookie = received.map((v) => v.split(";")[0]).join("; ");
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 1048576)
        throw Error("qualification_operator_response_unbounded");
      chunks.push(chunk);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!response.ok)
      throw Object.assign(Error("qualification_operator_api_failed"), {
        status: response.status,
        code: value?.error?.code,
      });
    return value;
  };
  return request;
}
