import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createDatabase,
  penpotConnections,
  penpotSources,
} from "../packages/database/dist/index.js";
import {
  encryptRepositoryCredential,
  decryptRepositoryCredential,
} from "../packages/git/dist/index.js";

const [mode, directory] = process.argv.slice(2);
const key = process.env.REPOSITORY_ENCRYPTION_KEY;
let cookie = "";
let token;
async function rpc(method, body) {
  const response = await fetch(
    `${process.env.PENPOT_ENDPOINT}/api/main/methods/${method}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Client": "concord",
        ...(token ? { Authorization: `Token ${token}` } : { Cookie: cookie }),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    },
  );
  assert.equal(response.ok, true, `${method}: HTTP ${response.status}`);
  if (response.headers.has("set-cookie"))
    cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(";", 1)[0])
      .join("; ");
  return response.json();
}
if (mode === "seed") {
  const account = {
    fullname: "Recovery tester",
    email: "restore@example.com",
    password: `Recovery!1-${randomUUID()}`,
  };
  const prepared = await rpc("prepare-register-profile", account);
  await rpc("register-profile", { token: prepared.token });
  const profile = await rpc("login-with-password", {
    email: account.email,
    password: account.password,
  });
  token = (await rpc("create-access-token", { name: "Restore drill" })).token;
  const file = await rpc("create-file", {
    name: "Refund dialog",
    projectId: profile.defaultProjectId,
  });
  const document = await rpc("get-file", { id: file.id });
  await writeFile(join(directory, "design.json"), JSON.stringify(document));
  await writeFile(join(directory, "file-id"), file.id);
  await writeFile(
    join(directory, "encrypted-token"),
    encryptRepositoryCredential({ token }, key),
  );
} else {
  const { db, pool } = createDatabase();
  try {
    const [connection] = await db.select().from(penpotConnections);
    const [source] = await db.select().from(penpotSources);
    token = decryptRepositoryCredential(
      connection.apiTokenEncrypted,
      key,
    ).token;
    const file = await rpc("get-file", { id: source.fileId });
    const original = JSON.parse(
      await readFile(join(directory, "design.json"), "utf8"),
    );
    assert.equal(file.id, original.id);
    assert.equal(file.name, original.name);
    assert.deepEqual(file.data, original.data);
    console.log(
      `PASS: restored connector authenticated to Penpot and opened file ${file.id} with the original design data.`,
    );
  } finally {
    await pool.end();
  }
}
