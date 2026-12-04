import { createDatabase } from "@concord/database";
import { bootstrapAdministrator } from "./bootstrap-administrator.js";

const email = process.env.BOOTSTRAP_EMAIL?.trim().toLowerCase();
const password = process.env.BOOTSTRAP_PASSWORD;
if (!email || !password || password.length < 12) {
  throw new Error(
    "BOOTSTRAP_EMAIL and BOOTSTRAP_PASSWORD of at least 12 characters are required",
  );
}

const { db, pool } = createDatabase();
const created = await bootstrapAdministrator(db, email, password);
if (created) {
  console.log(`Created bootstrap administrator ${email}`);
} else {
  console.log(`Bootstrap administrator ${email} already exists`);
}
await pool.end();
