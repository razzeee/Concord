import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { open } from "node:fs/promises";
import { constants } from "node:fs";
import { buildLocalImages, runBuildTool } from "./images.mjs";
import { digest } from "./plan.mjs";

function inputFor(context) {
  const plan = context?.plan ?? {};
  const qualification = plan.qualification ?? {};
  const imageInputs = qualification.images ?? context.imageInputs;
  if (
    !context?.installationId ||
    !context.snapshotRoot ||
    !context.archiveRoot ||
    !imageInputs
  )
    throw Error("build_context_invalid");
  return {
    installation: context.installationId,
    source: context.snapshotRoot,
    archiveRoot: context.archiveRoot,
    uid: context.serviceUid ?? process.getuid(),
    imageInputs: Object.fromEntries(
      ["node", "nginx", "rust", "playwright"].map((role) => [
        role,
        imageInputs[role],
      ]),
    ),
    resume: context.receipts?.images?.builds ?? context.builds,
  };
}

export async function runBuildTask(context, dependencies = {}) {
  const input = inputFor(context);
  if (process.getuid?.() === 0 || input.uid !== process.getuid?.())
    throw Error("builder_identity_invalid");
  const journalPath = `${input.archiveRoot}/build-journal.jsonl`;
  const binding = digest({
    installation: input.installation,
    source: input.source,
    uid: input.uid,
    images: input.imageInputs,
  });
  let records = [];
  if (!dependencies.record) {
    let file;
    try {
      file = await open(journalPath, constants.O_RDONLY | constants.O_NOFOLLOW);
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        stat.uid !== process.getuid() ||
        stat.nlink !== 1 ||
        stat.mode & 0o077 ||
        stat.size > 8 * 1024 * 1024
      )
        throw Error("build_journal_untrusted");
      const text = await file.readFile("utf8");
      if (text && !text.endsWith("\n")) throw Error("build_journal_incomplete");
      records = text
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      if (
        records.length &&
        (records[0].operation !== "context" || records[0].binding !== binding)
      )
        throw Error("build_journal_binding_changed");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    } finally {
      await file?.close();
    }
    input.resume = Object.fromEntries(
      records
        .filter(
          (record) =>
            record.operation === "image" && record.state === "verified",
        )
        .map((record) => [record.target, record]),
    );
    input.exports = Object.fromEntries(
      records
        .filter(
          (record) =>
            record.operation === "export" && record.state === "verified",
        )
        .map((record) => [record.target, record]),
    );
    input.bases = Object.fromEntries(
      records
        .filter(
          (record) =>
            record.operation === "base_image" && record.state === "verified",
        )
        .map((record) => [record.image, record]),
    );
  }
  const record =
    dependencies.record ??
    (async (value) => {
      const file = await open(
        journalPath,
        constants.O_WRONLY |
          constants.O_APPEND |
          constants.O_CREAT |
          constants.O_NOFOLLOW,
        0o600,
      );
      try {
        const stat = await file.stat();
        if (
          !stat.isFile() ||
          stat.uid !== process.getuid() ||
          stat.nlink !== 1 ||
          stat.mode & 0o077
        )
          throw Error("build_journal_untrusted");
        await file.writeFile(`${JSON.stringify(value)}\n`);
        await file.sync();
      } finally {
        await file.close();
      }
    });
  if (!records.length) await record({ operation: "context", binding });
  const space =
    dependencies.space ??
    (async () => {
      throw Error("build_space_reservation_required");
    });
  return buildLocalImages(input, { ...dependencies, record, space });
}

async function main() {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const iterator = lines[Symbol.asyncIterator]();
  const next = async () => {
    const line = await iterator.next();
    if (line.done || Buffer.byteLength(line.value) > 1048576)
      throw Error("build_task_channel_invalid");
    return JSON.parse(line.value);
  };
  try {
    const input = await next();
    if (input.stage !== "images" || !input.context)
      throw Error("build_task_input_invalid");
    const rpc = async (kind, data) => {
      process.stdout.write(
        JSON.stringify({ event: "request", kind, data }) + "\n",
      );
      const answer = await next();
      if (answer.ok !== true) throw Error("build_reservation_refused");
      return answer.result;
    };
    const result = await runBuildTask(input.context, {
      ...(input.context.qualificationRecording === true
        ? {
            run: (program, args, descriptor) =>
              runBuildTool(
                program,
                args,
                {
                  PATH: "/usr/bin:/bin",
                  LANG: "C",
                  HOME: "/var/lib/concord/runner-home",
                  XDG_RUNTIME_DIR: `/run/user/${process.getuid()}`,
                  CONTAINERS_CONF: "/etc/concord/podman-containers.conf",
                },
                descriptor,
                (observation) => rpc("qualification-command", observation),
              ),
          }
        : {}),
      space: async (key, path) => {
        if ((await rpc("space", { key, path })).reserved !== true)
          throw Error("build_reservation_refused");
      },
      completeSpace: async (key) => {
        if ((await rpc("space-complete", { key })).completed !== true)
          throw Error("build_reservation_refused");
      },
    });
    const archives = Object.fromEntries(
      Object.entries(result).map(([target, value]) => [
        target,
        {
          ...value.archive,
          id: value.id,
          name: value.name,
          ...(value.reference ? { reference: value.reference } : {}),
        },
      ]),
    );
    process.stdout.write(
      `${JSON.stringify({ event: "result", result: { version: "concord-build-manifest-v1", archives } })}\n`,
    );
  } finally {
    lines.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch(() => {
    process.stderr.write("concord_build_task_refused\n");
    process.exitCode = 3;
  });
}
