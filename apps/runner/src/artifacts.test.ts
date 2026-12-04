import { expect, test } from "vitest";
import { retainCommandOutput } from "./artifacts.js";

test("complete retained output is uploaded once while previews omit only the middle", async () => {
  const bytes = Buffer.concat([
    Buffer.alloc(32768, 65),
    Buffer.from("middle"),
    Buffer.alloc(32768, 90),
  ]);
  let uploaded: Uint8Array | undefined;
  const output = await retainCommandOutput(bytes, "prefix/stdout", 10485760, {
    bucket: "concord-results",
    put: async (_key, body) => {
      uploaded = body;
    },
  });
  expect(uploaded).toEqual(bytes);
  expect(output).toMatchObject({
    head: "A".repeat(32768),
    tail: "Z".repeat(32768),
    omittedBytes: 6,
  });
  await expect(
    retainCommandOutput(Buffer.alloc(11), "key", 10, {
      bucket: "concord-results",
      put: async () => {
        throw new Error("must not upload oversized data");
      },
    }),
  ).rejects.toThrow("command_output_limit");
});
