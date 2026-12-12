import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";

assert.equal(readFileSync("pin", "utf8"), "approved");
assert.throws(() => writeFileSync("/inputs/code/pin", "changed"));

function read(url) {
  return new Promise((resolve, reject) => {
    const client = connect(process.env.CONCORD_DESTINATION_SOCKET, () =>
      client.write(url + "\n"),
    );
    let data = "";
    client.on("data", (chunk) => (data += chunk));
    client.on("error", reject);
    client.on("end", () => resolve(JSON.parse(data)));
  });
}

if (process.env.CONCORD_SECRET_FILE) {
  assert.equal(process.env.CONCORD_DESTINATION_SOCKET, undefined);
  const file = process.env.CONCORD_SECRET_FILE;
  const value = readFileSync(file);
  const digest = createHash("sha256").update(value).digest("hex");
  const second = digest === process.argv[3];
  if (!second) assert.equal(digest, process.argv[1]);
  assert.throws(() => writeFileSync(file, "changed"), { code: "EPERM" });
  console.log(value.toString());
  console.error(value.toString());
  writeFileSync(value.toString(), value);
  process.exitCode = second ? 17 : Number(process.argv[2]);
} else {
  const url = process.env.CONCORD_DESTINATION_ORIGIN + "/allowed";
  assert.equal((await read("https://denied.invalid/")).status, 403);
  const response = await read(url);
  assert.equal(response.status, 200);
  assert.equal(Buffer.from(response.bytes).toString(), "approved");
  assert.equal((await read(url)).status, 403);
}
