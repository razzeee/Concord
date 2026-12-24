import { createInterface } from "node:readline/promises";
import { createDatabase } from "@werkli/database";
import { bootstrapAdministrator } from "./bootstrap-administrator.js";
import { suggestHandle } from "./handles.js";
import { handleSchema } from "@werkli/contracts";

const email = process.env.BOOTSTRAP_EMAIL?.trim().toLowerCase();
const password = process.env.BOOTSTRAP_PASSWORD;
if (!email || !password || password.length < 12) {
  throw new Error(
    "BOOTSTRAP_EMAIL and BOOTSTRAP_PASSWORD of at least 12 characters are required",
  );
}

const { db, pool } = createDatabase();
const origin = process.env.WEB_ORIGIN ?? "http://localhost:5173";
const domain = new URL(origin).host;
let handle = process.env.BOOTSTRAP_HANDLE ?? (await suggestHandle(db));
console.log(
  "New accounts have a permanent handle. Repository readers can see it in Git history and link contributions across projects.",
);
if (process.stdin.isTTY && !process.env.BOOTSTRAP_HANDLE) {
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    handle =
      (
        await prompt.question(
          `Use @${handle}@${domain} or enter another name: `,
        )
      ).trim() || handle;
    if (
      (
        await prompt.question(
          `Confirm @${handle}@${domain} for a new account? [y/N] `,
        )
      ).toLowerCase() !== "y"
    )
      throw new Error("Cancelled");
  } finally {
    prompt.close();
  }
}
if (!handleSchema.safeParse(handle).success)
  throw new Error(
    "Set BOOTSTRAP_HANDLE to 1 to 30 lowercase letters, digits or underscores.",
  );
console.log(`Handle for a new account: @${handle}@${domain}`);
try {
  const created = await bootstrapAdministrator(db, email, password, {
    origin,
    handle,
  });
  if (created) {
    console.log(`Created bootstrap administrator @${handle}@${domain}`);
  } else {
    console.log("Bootstrap administrator already exists");
  }
} catch (error) {
  if (!(
    error instanceof Error &&
    "errorCode" in error &&
    error.errorCode === "reserved_handle"
  ))
    throw error;
  console.error(
    `${error.message} Try BOOTSTRAP_HANDLE=${await suggestHandle(db)}.`,
  );
  process.exitCode = 1;
} finally {
  await pool.end();
}
