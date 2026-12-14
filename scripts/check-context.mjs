import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { capabilitySchema } from "../packages/contracts/dist/index.js";
import { parseContextSnapshot } from "../packages/context/dist/index.js";

function check(root) {
  const files = readdirSync(join(root, "context"), {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return {
        path: relative(root, path),
        content: readFileSync(path, "utf8"),
      };
    });
  const { artifacts } = parseContextSnapshot(files, capabilitySchema.options);
  if (!artifacts.length)
    throw new Error(`No context artifacts found in ${root}`);
  let count = 0;
  for (const artifact of artifacts) {
    for (const error of artifact.errors) {
      console.error(
        `${artifact.path}${error.field ? `:${error.field}` : ""}: ${error.message}`,
      );
      count++;
    }
  }
  console.log(`Checked ${artifacts.length} artifacts: ${count} errors`);
  if (count) process.exitCode = 1;
}

try {
  if (process.argv.length !== 3)
    throw new Error("Usage: pnpm context:check <repository>");
  check(resolve(process.argv[2]));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
