import { execFile } from "node:child_process";
import {
  copyFile,
  link,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rename,
  rm,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const git = promisify(execFile);

export type TemporaryWorkbenchIndex = {
  env: {
    GIT_INDEX_FILE: string;
    GIT_OBJECT_DIRECTORY: string;
    GIT_ALTERNATE_OBJECT_DIRECTORIES: string;
  };
  index: string;
};

export async function withTemporaryWorkbenchIndex<T>(
  cwd: string,
  useIndex: (input: TemporaryWorkbenchIndex) => Promise<T>,
) {
  const { stdout } = await git(
    "git",
    [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "objects",
      "--git-path",
      "index",
    ],
    { cwd, timeout: 15_000 },
  );
  const [objects, index] = stdout.trimEnd().split("\n");
  if (!objects || !index)
    throw new Error("Missing Git index or object directory");
  const directory = await mkdtemp(join(dirname(objects), "concord-index-"));
  const env = {
    GIT_INDEX_FILE: join(directory, "index"),
    GIT_OBJECT_DIRECTORY: join(directory, "objects"),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: objects,
  };
  try {
    await mkdir(env.GIT_OBJECT_DIRECTORY);
    return await useIndex({ env, index });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function publishWorkbenchCommit(
  { index, env }: TemporaryWorkbenchIndex,
  createCommit: () => Promise<string>,
  updateHead: (sha: string) => Promise<void>,
) {
  const {
    GIT_INDEX_FILE: stagedIndex,
    GIT_OBJECT_DIRECTORY: stagedObjects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: repositoryObjects,
  } = env;
  const lockPath = `${index}.lock`;
  const lock = await open(lockPath, "wx", 0o600);
  let published = false;
  try {
    await lock.close();
    const sha = await createCommit();
    const directories = await readdir(stagedObjects);
    for (const directory of directories.filter((name) =>
      /^(?:[0-9a-f]{2}|pack)$/u.test(name),
    )) {
      const source = join(stagedObjects, directory);
      const target = join(repositoryObjects, directory);
      const objects = await readdir(source);
      await mkdir(target, { recursive: true });
      objects.sort(
        (a, b) => Number(a.endsWith(".idx")) - Number(b.endsWith(".idx")),
      );
      for (const object of objects) {
        await link(join(source, object), join(target, object)).catch(
          (error) => {
            if (error.code !== "EEXIST") throw error;
          },
        );
      }
    }
    await copyFile(stagedIndex, lockPath);
    await updateHead(sha);
    await rename(lockPath, index);
    published = true;
    return sha;
  } finally {
    if (!published) await rm(lockPath, { force: true });
  }
}
