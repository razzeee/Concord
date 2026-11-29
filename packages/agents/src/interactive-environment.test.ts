import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { expect, test, vi } from "vitest";
import { openInteractivePiSession } from "./interactive.js";
import * as pi from "./pi-durable.js";

test("a reviewed Workbench session requests exact argv without executing a shell in the editing guest", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-reviewed-"));
  const config = { storageDir, model: "fixture", provider: "fixture" };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({ provider: config.provider, models: [{ id: config.model }] });
  const command = { executable: "git", arguments: ["diff", "--", "two words.txt"], workingDirectory: "." };
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("bash", { command: "pwd" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("request_command", command), { stopReason: "toolUse" }),
    fauxAssistantMessage("Waiting for review"),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi.spyOn(pi, "createConfiguredModelsWithStore").mockResolvedValue(models);
  const env = new NodeExecutionEnv({ cwd: storageDir });
  const exec = vi.spyOn(env, "exec");
  const requestCommand = vi.fn().mockResolvedValue({ id: crypto.randomUUID(), status: "waiting_for_approval" });
  let session;
  try {
    session = await openInteractivePiSession({ ...config, env, requestCommand });
    const requester = crypto.randomUUID();
    await session.submit("Inspect the diff", "follow-up", requester);
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);
    expect(exec).not.toHaveBeenCalled();
    expect(requestCommand).toHaveBeenCalledExactlyOnceWith(command, expect.any(String), requester);
    expect((await session.snapshot()).items).toContainEqual(expect.objectContaining({ kind: "tool_result", text: expect.stringContaining("waiting_for_approval") }));
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("reopening a saved Workbench thread runs tools in the supplied environment", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-thread-"));
  const config = { storageDir, model: "fixture", provider: "fixture" };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({ provider: config.provider, models: [{ id: config.model }] });
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("bash", { command: "pwd" }), { stopReason: "toolUse" }),
    fauxAssistantMessage("Done"),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi.spyOn(pi, "createConfiguredModelsWithStore").mockResolvedValue(models);
  const env = new NodeExecutionEnv({ cwd: "/workspace" });
  const exec = vi.spyOn(env, "exec").mockResolvedValue({ ok: true, value: { exitCode: 0 } });
  let session;
  try {
    session = await openInteractivePiSession({ ...config, worktreeDir: storageDir });
    await session.close();
    session = await openInteractivePiSession({ ...config, env });
    expect((await session.conversation.agent(BACKGROUND_CONTEXT)).cwd).toBe(env.cwd);
    await session.submit("Show the working directory");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);
    expect(exec).toHaveBeenCalledOnce();
    expect(exec.mock.calls[0]?.slice(0, 2)).toEqual(["pwd", expect.objectContaining({ cwd: env.cwd })]);
    expect((await session.snapshot()).items).toContainEqual(expect.objectContaining({ kind: "tool_result", isError: false }));
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});
