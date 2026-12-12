import { expect, test } from "vitest";
import {
  commandSigningKeys,
  signWorkbenchReceipt,
  verifyWorkbenchReceipt,
  signCommandRequest,
  verifyCommandSignature,
} from "./protocol.js";

const key = Buffer.alloc(32, 7).toString("base64");
test("Workbench receipt authenticates the result bytes and signed dispatch", () => {
  const mac = signWorkbenchReceipt(key, "dispatch", "result");
  verifyWorkbenchReceipt(key, "dispatch", "result", mac);
  for (const [request, result] of [
    ["other", "result"],
    ["dispatch", "modified"],
  ] as const)
    expect(() => verifyWorkbenchReceipt(key, request, result, mac)).toThrow();
});
const identity = {
  requestOperationId: "11111111-1111-4111-8111-111111111111",
  executionOperationId: "11111111-1111-4111-8111-111111111111",
  policyDecisionId: "22222222-2222-4222-8222-222222222222",
};
test.each(["prepare", "prepare/fail"])(
  "signs only the exact source action %s and its complete bytes",
  (action) => {
    const input = {
      ...identity,
      requestOperationId: "33333333-3333-4333-8333-333333333333",
      body: '{"credential":"canary"}',
      method: "POST",
      route: `/commands/executions/${identity.executionOperationId}/${action}`,
    };
    const headers = signCommandRequest(input, { keyId: "v1", key });
    expect(verifyCommandSignature(input, headers, { v1: key })).toHaveProperty(
      "bodyDigest",
    );
    for (const changed of [
      { body: '{"credential":"rotated"}' },
      { route: input.route + "/" },
      { requestOperationId: identity.requestOperationId },
    ])
      expect(() =>
        verifyCommandSignature({ ...input, ...changed }, headers, { v1: key }),
      ).toThrow();
  },
);
test("rotation accepts distinct current and previous keys without accepting ambiguous key IDs", () => {
  expect(
    commandSigningKeys(
      { keyId: "v2", key },
      JSON.stringify({ v1: Buffer.alloc(32, 8).toString("base64") }),
    ),
  ).toHaveProperty("v1");
  expect(() =>
    commandSigningKeys(
      { keyId: "v1", key },
      JSON.stringify({ v1: Buffer.alloc(32, 8).toString("base64") }),
    ),
  ).toThrow();
  expect(() => commandSigningKeys(undefined, "[]")).toThrow();
  expect(() => commandSigningKeys(undefined, '{"v1":"short"}')).toThrow();
});
test("signed commands bind exact bytes, method, route, operation and freshness", () => {
  const input = {
    body: JSON.stringify(identity),
    method: "POST",
    route: "/commands/executions",
    ...identity,
  };
  const headers = signCommandRequest(
    input,
    { keyId: "v1", key },
    1000,
    "33333333-3333-4333-8333-333333333333",
  );
  expect(
    verifyCommandSignature(input, headers, { v1: key }, 1000),
  ).toMatchObject({ nonce: "33333333-3333-4333-8333-333333333333" });
  for (const changed of [
    { body: input.body + " " },
    { method: "GET" },
    { route: "/commands/executions/wrong/cancel" },
    { policyDecisionId: identity.requestOperationId },
  ]) {
    expect(() =>
      verifyCommandSignature(
        { ...input, ...changed },
        headers,
        { v1: key },
        1000,
      ),
    ).toThrow("command_authentication_failed");
  }
  expect(() =>
    verifyCommandSignature(input, headers, { v1: key }, 1061),
  ).toThrow();
  expect(() => verifyCommandSignature(input, headers, {}, 1000)).toThrow();
});
