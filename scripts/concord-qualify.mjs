import { open, readdir } from "node:fs/promises";
import { constants } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline/promises";
import { recordCandidate } from "./concord-setup/qualification-candidate.mjs";
import {
  resolveCandidate,
  openRegular,
} from "./concord-setup/qualification-resolver.mjs";
import {
  prepareVm,
  launchVm,
  shutdownVm,
  ownedDirectory,
} from "./concord-setup/qualification-launch.mjs";
import { reviewRecipe } from "./concord-setup/qualification-review.mjs";
import { sourceManifest, discoverHost } from "./concord-setup/discover.mjs";
import { openPath, readBounded } from "./concord-setup/qualification-files.mjs";

async function json(path, limit = 16 * 1024 ** 2) {
  const f = await openRegular(resolve(path), limit);
  try {
    return JSON.parse(await readBounded(f, limit));
  } finally {
    await f.close();
  }
}
async function write(path, value) {
  const f = await open(path, "wx", 0o600);
  try {
    await f.writeFile(`${JSON.stringify(value, null, 2)}\n`);
    await f.sync();
  } finally {
    await f.close();
  }
}
async function confirm(phrase, description) {
  if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY)
    return false;
  console.log(JSON.stringify(description, null, 2));
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    return (await terminal.question(`Type ${phrase}: `)) === phrase;
  } finally {
    terminal.close();
  }
}
export async function main(args) {
  if (process.getuid() === 0) throw Error("nonroot_operator_required");
  if (args.length === 1 && args[0] === "--help") {
    console.log(
      "Concord qualification commands: record-candidate, resolve-candidate, prepare-vm, launch-vm, shutdown-vm, review-evidence. Every command requires --workdir. VM launch is currently blocked on unresolved private execution-disk ownership. Resolution/preparation require explicit inputs; preparation also requires a local raw image SHA-256, guest helper and exact CPU/memory/disk resources. See docs/automatic-setup-qualification.md for the input schema, blocker and commands.",
    );
    return 0;
  }
  const [command, ...rest] = args;
  const options = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (
      !rest[i]?.startsWith("--") ||
      !rest[i + 1] ||
      Object.hasOwn(options, rest[i])
    )
      throw Error("qualification_arguments_invalid");
    options[rest[i]] = rest[i + 1];
  }
  const allowed = {
    "record-candidate": ["--workdir"],
    "resolve-candidate": ["--workdir", "--inputs"],
    "prepare-vm": [
      "--workdir",
      "--image",
      "--image-sha256",
      "--guest-helper",
      "--inputs",
      "--cpus",
      "--memory-mib",
      "--disk-bytes",
    ],
    "launch-vm": ["--workdir"],
    "shutdown-vm": ["--workdir"],
    "review-evidence": ["--workdir"],
  }[command];
  if (!allowed || Object.keys(options).sort().join() !== allowed.sort().join())
    throw Error("qualification_arguments_invalid");
  const workdir = resolve(options["--workdir"]);
  if (command === "record-candidate" || command === "resolve-candidate") {
    let report;
    if (command === "record-candidate")
      report = await recordCandidate(resolve("."));
    else
      try {
        report = await resolveCandidate(
          await sourceManifest(resolve(".")),
          await discoverHost(),
          await json(options["--inputs"]),
        );
      } catch (error) {
        report = {
          version: "concord-unresolved-input-candidate-v1",
          status: "unknown",
          executable: false,
          qualified: false,
          blockers: [
            /^[a-z_]+$/.test(error.message)
              ? error.message
              : "qualification_cache_unknown",
          ],
        };
      }
    const directory = await ownedDirectory(workdir, true);
    try {
      await write(`/proc/self/fd/${directory.fd}/candidate.json`, report);
      await directory.sync();
    } finally {
      await directory.close();
    }
    console.log(
      JSON.stringify({
        report: join(workdir, "candidate.json"),
        qualified: false,
        executable: false,
        blockers: report.blockers ?? ["qualification_execution_required"],
      }),
    );
    return 2;
  }
  if (command === "prepare-vm") {
    const result = await prepareVm({
      source: resolve("."),
      workdir,
      image: resolve(options["--image"]),
      imageDigest: options["--image-sha256"],
      helper: resolve(options["--guest-helper"]),
      inputs: await json(options["--inputs"]),
      resources: {
        cpus: Number(options["--cpus"]),
        memoryMiB: Number(options["--memory-mib"]),
        diskBytes: Number(options["--disk-bytes"]),
      },
    });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  if (command === "launch-vm") {
    const result = await launchVm(workdir, confirm);
    console.log(JSON.stringify(result, null, 2));
    return result.status === "executed-awaiting-review" ? 0 : 2;
  }
  if (command === "shutdown-vm") {
    console.log(JSON.stringify(await shutdownVm(workdir, confirm)));
    return 0;
  }
  const directory = await openPath(workdir, true);
  try {
    const stat = await directory.stat();
    if (stat.uid !== process.getuid() || stat.mode & 0o077)
      throw Error("qualification_review_directory_untrusted");
    const root = `/proc/self/fd/${directory.fd}`;
    const read = async (name) => {
      const f = await open(
        `${root}/${name}`,
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      try {
        const s = await f.stat();
        if (
          !s.isFile() ||
          s.uid !== process.getuid() ||
          s.nlink !== 1 ||
          s.mode & 0o077 ||
          s.size > 16 * 1024 ** 2
        )
          throw Error("qualification_review_file_untrusted");
        return JSON.parse(await readBounded(f, 16 * 1024 ** 2));
      } finally {
        await f.close();
      }
    };
    const names = (await readdir(root))
      .filter((n) => /^event-\d+\.json$/.test(n))
      .sort((a, b) => Number(a.slice(6, -5)) - Number(b.slice(6, -5)));
    const events = [];
    for (const name of names) events.push(await read(name));
    const review = reviewRecipe(
      await read("launch.json"),
      (await read("guest-plan.json")).guest,
      events,
    );
    if (
      !(await confirm(
        `review concord-qualification ${review.reportHash}`,
        review,
      ))
    )
      return 2;
    await write(`${root}/reviewed-recipe.json`, review);
    console.log(
      JSON.stringify({
        review: join(workdir, "reviewed-recipe.json"),
        promotion: "manual-source-review-required",
      }),
    );
    return 0;
  } finally {
    await directory.close();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(
      /^[a-z_]+$/.test(error.message)
        ? error.message
        : "qualification_failed_retained",
    );
    process.exitCode = 3;
  }
}
