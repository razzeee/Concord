import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

const folder = join(import.meta.dirname, "drizzle");
const journal = "meta/_journal.json";
const git = (...args) =>
  execFileSync("git", args, { cwd: import.meta.dirname });

export function checkHistory(current, base) {
  const { entries } = current;
  if (!Array.isArray(entries) || !entries.length)
    throw new Error("Missing migration history");
  if (!isDeepStrictEqual(entries.slice(0, base.length), base))
    throw new Error("Existing journal entries changed or disappeared");
  const files = new Set(current.files);
  for (const [index, entry] of entries.entries()) {
    if (
      entry.idx !== index ||
      !entry.tag?.startsWith(`${String(index).padStart(4, "0")}_`)
    )
      throw new Error(
        `Expected migration index and filename ${index}, got ${entry.tag}`,
      );
    if (
      !Number.isSafeInteger(entry.when) ||
      entry.when <= (entries[index - 1]?.when ?? 0)
    )
      throw new Error(`Migration timestamp must increase: ${entry.tag}`);
    if (!files.delete(`${entry.tag}.sql`))
      throw new Error(`Missing SQL for ${entry.tag}`);
  }
  if (files.size)
    throw new Error(`Untracked by journal: ${[...files].join(", ")}`);
}

async function replay(url, directories) {
  const name = `migration_check_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    try {
      const target = new URL(url);
      target.pathname = `/${name}`;
      const client = new pg.Client({ connectionString: target.href });
      await client.connect();
      try {
        for (const migrationsFolder of directories)
          await migrate(drizzle(client), { migrationsFolder });
        const { rows } = await client.query(
          "SELECT hash, created_at::text AS stamp FROM drizzle.__drizzle_migrations ORDER BY id",
        );
        return rows;
      } finally {
        await client.end();
      }
    } finally {
      await admin.query(`DROP DATABASE ${name}`);
    }
  } finally {
    await admin.end();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const ref =
    args.find((arg) => arg !== "--upgrade") ??
    git("merge-base", "HEAD", "origin/main").toString().trim();
  const base = /^0{40}$/.test(ref)
    ? null
    : git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`)
        .toString()
        .trim();
  const previous = (path) =>
    git("show", `${base}:packages/database/drizzle/${path}`);
  const prior = base ? JSON.parse(previous(journal)) : { entries: [] };
  const { entries } = JSON.parse(readFileSync(join(folder, journal)));
  const files = readdirSync(folder).filter((file) => file.endsWith(".sql"));
  checkHistory({ entries, files }, prior.entries);
  const expected = entries.map(({ tag, when }, index) => {
    const file = `${tag}.sql`;
    const bytes = readFileSync(join(folder, file));
    if (index < prior.entries.length && !bytes.equals(previous(file)))
      throw new Error(`Existing migration changed: ${file}`);
    return {
      hash: createHash("sha256").update(bytes).digest("hex"),
      stamp: String(when),
    };
  });
  console.log(
    `${entries.length} migrations, ${prior.entries.length} preserved from ${ref}`,
  );
  if (!args.includes("--upgrade")) return;
  const url = process.env.TEST_DATABASE_URL;
  if (
    !url ||
    new URL(url).search ||
    !["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname)
  )
    throw new Error(
      "Set TEST_DATABASE_URL to a disposable local PostgreSQL instance",
    );
  const temp = mkdtempSync(join(tmpdir(), "concord-migrations-"));
  try {
    const prefix = join(temp, "drizzle");
    mkdirSync(join(prefix, "meta"), { recursive: true });
    writeFileSync(join(prefix, journal), JSON.stringify(prior));
    for (const { tag } of prior.entries)
      copyFileSync(join(folder, `${tag}.sql`), join(prefix, `${tag}.sql`));
    for (const path of [[folder], [prefix, folder, folder]]) {
      if (!isDeepStrictEqual(await replay(url, path), expected))
        throw new Error(
          `Unexpected migration history after ${path.length === 1 ? "fresh install" : "upgrade"}`,
        );
    }
    console.log(
      "Fresh and repeated upgrade histories match all SQL hashes and timestamps",
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) await main();
