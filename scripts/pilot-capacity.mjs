import { readFileSync, statfsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

function diskHeadroom({ blocks, bavail, bsize }, reserve) {
  const free = bavail * bsize;
  if (blocks <= 0 || free <= reserve || bavail <= blocks * 0.2)
    throw new Error("Insufficient disk reserve");
  return free;
}

function summary(times) {
  times.sort((a, b) => a - b);
  return {
    count: times.length,
    p95Ms: times.length
      ? Math.ceil(times[Math.ceil(times.length * 0.95) - 1])
      : null,
  };
}

export async function rehearse(
  config,
  { request = fetch, wait = delay, disk = statfsSync } = {},
) {
  const { origin, sessions, minutes, dataPath, reserveBytes } = config;
  if (
    typeof origin !== "string" ||
    !/^https?:\/\/127\.0\.0\.1:\d+$/.test(origin) ||
    !Number.isInteger(minutes) ||
    minutes < 1 ||
    minutes > 60 ||
    !Number.isSafeInteger(reserveBytes) ||
    reserveBytes < 1 ||
    !Array.isArray(sessions) ||
    sessions.length < 1 ||
    sessions.length > 24
  )
    throw new Error(
      "Expected a loopback origin, 1 to 60 minutes, a disk reserve and 1 to 24 sessions",
    );
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  for (const { workspace, draft, token } of sessions) {
    if (
      !uuid.test(workspace) ||
      !uuid.test(draft) ||
      !/^[a-zA-Z0-9_-]{43}$/.test(token)
    )
      throw new Error("Invalid disposable session");
  }
  if (
    new Set(sessions.map((s) => s.draft)).size !== sessions.length ||
    new Set(sessions.map((s) => s.token)).size !== sessions.length
  )
    throw new Error("Each session needs a separate account token and draft");

  const reads = [];
  const saves = [];
  let minimumFreeBytes = Infinity;
  const stop = new AbortController();
  async function visit({ workspace, draft, token }, save) {
    const url = `${origin}/api/workspaces/${workspace}/drafts/${draft}`;
    async function send(body) {
      const start = performance.now();
      const response = await request(url, {
        method: body ? "PATCH" : "GET",
        headers: {
          cookie: `werkli_session=${token}`,
          ...(body && { "content-type": "application/json" }),
        },
        body: body && JSON.stringify(body),
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(10000)]),
        redirect: "error",
      });
      if (!response.ok) throw new Error(`Unexpected HTTP ${response.status}`);
      const result = await response.json();
      if (
        result.workspaceId !== workspace ||
        result.id !== draft ||
        result.status !== "draft" ||
        result.artifact?.type !== "story" ||
        !result.artifact.title.startsWith("[capacity] ") ||
        !result.updatedAt
      )
        throw new Error("Expected a disposable capacity Story");
      (body ? saves : reads).push(performance.now() - start);
      return result;
    }
    const { artifact, updatedAt } = await send();
    if (save) {
      const markdown = artifact.markdown.endsWith("\nCapacity sample.")
        ? artifact.markdown.slice(0, -"\nCapacity sample.".length)
        : `${artifact.markdown}\nCapacity sample.`;
      const saved = await send({
        ...artifact,
        markdown,
        expectedUpdatedAt: updatedAt,
      });
      if (saved.artifact.markdown !== markdown)
        throw new Error("Save mismatch");
    }
  }

  try {
    const start = performance.now();
    for (let tick = 0; tick < minutes * 6; tick++) {
      if (tick)
        await wait(Math.max(0, start + tick * 10000 - performance.now()));
      minimumFreeBytes = Math.min(
        minimumFreeBytes,
        diskHeadroom(disk(dataPath), reserveBytes),
      );
      await Promise.all(
        sessions.map((session) => visit(session, tick % 6 === 5)),
      );
    }
    minimumFreeBytes = Math.min(
      minimumFreeBytes,
      diskHeadroom(disk(dataPath), reserveBytes),
    );
    return {
      sessions: sessions.length,
      reads: summary(reads),
      saves: summary(saves),
      minimumFreeBytes,
    };
  } finally {
    stop.abort();
  }
}

if (import.meta.main) {
  try {
    if (process.argv[2] !== "--disposable")
      throw new Error("Disposable installation required");
    console.log(
      JSON.stringify(await rehearse(JSON.parse(readFileSync(0, "utf8")))),
    );
  } catch (error) {
    console.error(
      "Capacity rehearsal stopped:",
      error.constructor === Error
        ? error.message
        : "Check the fixture and local service",
    );
    process.exitCode = 1;
  }
}
