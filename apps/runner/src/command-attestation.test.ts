import { expect, test } from "vitest";
import { validateAttestation } from "./command-attestation.js";
import {
  attestationFixture,
  expectedFixture,
} from "./command-runtime-fixtures.js";

const binding = {
  operation: "11111111-1111-4111-8111-111111111111",
  challenge: "a".repeat(64),
  configurationDigest: "b".repeat(64),
  expected: await expectedFixture(
    "c".repeat(64),
    10001,
    "22222222-2222-4222-8222-222222222222",
    [{ kind: "code", revision: "d".repeat(40), path: "/base/code" }],
    "/slot",
    "/socket",
  ),
};
test("protected attestation binds actual input identities, challenge, digest and bounded effective state", () => {
  expect(
    validateAttestation(attestationFixture(binding), binding).operation,
  ).toBe(binding.operation);
  for (const change of [
    { challenge: "e".repeat(64) },
    { configurationDigest: "f".repeat(64) },
    { operation: crypto.randomUUID() },
  ])
    expect(() =>
      validateAttestation(
        attestationFixture({ ...binding, ...change }),
        binding,
      ),
    ).toThrow();
  expect(() => validateAttestation(Buffer.alloc(262145), binding)).toThrow();
  const duplicate = attestationFixture(binding)
    .toString()
    .replace('"uid":1000', '"uid":0,"uid":1000');
  expect(() => validateAttestation(Buffer.from(duplicate), binding)).toThrow();
});
test("input descendants must be read-only with proven parentage and host secret mounts are rejected", () => {
  const original = JSON.parse(attestationFixture(binding).toString());
  for (const added of [
    {
      ...original.mounts[2],
      id: 100,
      parent: 3,
      destination: "/inputs/code/nested",
      options: ["rw"],
    },
    {
      ...original.mounts[2],
      id: 100,
      parent: 999,
      destination: "/inputs/code/nested",
    },
    { ...original.mounts[2], id: 100, destination: "/run/secrets" },
  ]) {
    expect(() =>
      validateAttestation(
        Buffer.from(
          JSON.stringify({ ...original, mounts: [...original.mounts, added] }),
        ),
        binding,
      ),
    ).toThrow();
  }
  original.expected.inputs[0].inode = "3";
  expect(() =>
    validateAttestation(Buffer.from(JSON.stringify(original)), binding),
  ).toThrow();
});

test("read-only does not authorize an unrecorded input submount or a substituted workspace", () => {
  const original = JSON.parse(attestationFixture(binding).toString());
  const foreign = {
    ...original.mounts[2],
    id: 100,
    parent: 3,
    destination: "/inputs/code/nested",
    root: "/secrets",
    device: "0:99",
  };
  expect(() =>
    validateAttestation(
      Buffer.from(
        JSON.stringify({ ...original, mounts: [...original.mounts, foreign] }),
      ),
      binding,
    ),
  ).toThrow();
  original.mounts[1].root = "/other-slot";
  original.mounts[1].device = "0:99";
  expect(() =>
    validateAttestation(Buffer.from(JSON.stringify(original)), binding),
  ).toThrow();
});
test("attestation accepts the SHA-256 revisions already accepted by source contracts", () => {
  const sha256 = {
    ...binding,
    expected: {
      ...binding.expected,
      inputs: [{ ...binding.expected.inputs[0]!, revision: "d".repeat(64) }],
    },
  };
  expect(
    validateAttestation(attestationFixture(sha256), sha256).expected.inputs[0]!
      .revision,
  ).toBe("d".repeat(64));
});
