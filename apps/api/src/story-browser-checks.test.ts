import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { expect, test } from "vitest";
import { createSession, sessionCookieName } from "@werkli/auth";
import { createCommandArtifactStore } from "@werkli/commands/artifact-store";
import {
  expireQueuedBrowserChecks,
  prepareCommandExecution,
  finishCommandExecution,
} from "@werkli/commands/execution";
import { commandBodyDigest } from "@werkli/commands/protocol";
import {
  commandJobSchema,
  commandResultSchema,
  draftPreviewAction,
  draftPreviewExpectation,
  previewScreenshotAction,
  previewScreenshotExpectation,
} from "@werkli/contracts";
import {
  createDatabase,
  migrateDatabase,
  repositoryConnections,
  contextIndexRuns,
  indexedContextArtifacts,
  indexedApplicationFiles,
  applicationIndexRuns,
  jobOutbox,
  commandExecutions,
  commandRequests,
  storyBrowserChecks,
  users,
  workspaces,
  workspaceMemberships,
} from "@werkli/database";
import { createApp } from "./app.js";

const guests = process.env.TEST_GUEST_INTEGRATIONS;
test.skipIf(!process.env.TEST_DATABASE_URL).each(
  guests
    ? [
        ["persistent", "Passed", "The submitted draft is listed after reload."],
        ["transient", "Failed", "The list is empty after reload."],
        ["missing", "Blocked", "The contributor fixture is missing."],
      ]
    : [["persistent", "Passed", draftPreviewExpectation]],
)(
  "confirmations preserve both pins and passage; a copied screenshot requires current access (%s)",
  async (fixture, outcome, observation) => {
    const url = process.env.TEST_DATABASE_URL!;
    await migrateDatabase(url);
    const { db, pool } = createDatabase(url);
    const dir = await mkdtemp(join(tmpdir(), "story-checks-"));
    const store = createCommandArtifactStore({ WERKLI_ARTIFACT_DIR: dir })!;
    const manifest = JSON.stringify({ fixture, requireScreenshot: true });
    let applicationRevision = "b".repeat(40);
    if (guests) {
      const cwd = join(dir, "preview");
      await mkdir(cwd);
      for (const file of ["draft-preview.html", "draft-preview.mjs"])
        await copyFile(
          join(import.meta.dirname, "../../../tests/isolation", file),
          join(cwd, file),
        );
      await writeFile(join(cwd, "werkli-draft-preview.json"), manifest);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
      git("init", "-q", "--template=");
      git("add", ".");
      git(
        "-c",
        "user.name=Werkli",
        "-c",
        "user.email=guest@werkli.invalid",
        "commit",
        "-qm",
        "Preview",
        "--no-gpg-sign",
      );
      applicationRevision = git("rev-parse", "HEAD");
    }
    let ready = false;
    const app = await createApp({
      databaseUrl: url,
      webOrigin: "http://web.test",
      cookieSecure: false,
      logger: false,
      repositoryEncryptionKey: Buffer.alloc(32, 1).toString("base64"),
      commandArtifacts: store,
      browserRunnerReady: async () => ready,
    });
    const workspaceId = randomUUID(),
      otherId = randomUUID(),
      engineer = randomUUID(),
      viewer = randomUUID();
    const path = `/api/workspaces/${workspaceId}/stories/submit/browser-checks`;
    try {
      for (const id of [workspaceId, otherId])
        await db.insert(workspaces).values({
          id,
          slug: id,
          name: "Drafts",
          capabilities: ["core", "product"],
        });
      for (const id of [engineer, viewer])
        await db.insert(users).values({
          id,
          email: `${id}@example.test`,
          name: id,
          passwordHash: "unused",
        });
      await db.insert(workspaceMemberships).values([
        { workspaceId, userId: engineer, roles: ["engineer"] },
        { workspaceId, userId: viewer, roles: ["viewer"] },
        { workspaceId: otherId, userId: viewer, roles: ["viewer"] },
      ]);
      const cookie = async (id: string) =>
        `${sessionCookieName}=${(await createSession(db, id)).token}`;
      const contributor = await cookie(engineer),
        reviewer = await cookie(viewer);
      const get = (path: string, cookie: string) =>
        app.inject({ url: path, headers: { cookie } });
      const workspaceCommandCount = () =>
        db.$count(
          commandRequests,
          eq(commandRequests.workspaceId, workspaceId),
        );
      const post = (payload: object, cookie = contributor) =>
        app.inject({
          url: path,
          method: "POST",
          headers: { cookie, origin: "http://web.test" },
          payload: {
            confirmationId: randomUUID(),
            expectedActorId: cookie === reviewer ? viewer : engineer,
            ...payload,
          },
        });
      const revision = "a".repeat(40);
      const [context] = await db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "context",
          status: "current",
          currentRevision: revision,
        })
        .returning();
      const [code] = await db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "primary_application",
          fullName: "drafts/web",
          url: "https://example.test/disposable.git",
          status: "current",
          currentRevision: applicationRevision,
        })
        .returning();
      const [run] = await db
        .insert(contextIndexRuns)
        .values({
          workspaceId,
          connectionId: context!.id,
          revision,
          jobId: randomUUID(),
          status: "completed",
          current: true,
        })
        .returning();
      const markdown =
        "## Acceptance criteria\n- Submit a draft.\n- Keep it after reload.";
      const [story] = await db
        .insert(indexedContextArtifacts)
        .values({
          runId: run!.id,
          path: "context/product/stories/submit.md",
          stableId: "submit",
          type: "story",
          status: "approved",
          markdown,
          authoritative: true,
          searchDocument: "",
          capabilities: ["product"],
        })
        .returning();
      const before = (await get(path, reviewer)).json();
      expect(before.attempts).toEqual([]);
      const proposal = {
        application: before.application,
        storyRevision: revision,
        criterion: before.criteria[1],
        action: draftPreviewAction,
        expected: draftPreviewExpectation,
        width: 390,
        height: 844,
      };
      const mcp = async (name: string, args: object, cookie = contributor) =>
        (
          await app.inject({
            url: `/api/workspaces/${workspaceId}/mcp`,
            method: "POST",
            headers: { cookie, origin: "http://web.test" },
            payload: {
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name, arguments: { storyId: "submit", ...args } },
            },
          })
        ).json();
      expect(proposal.application.fullName).toBe("drafts/web");
      const untrusted = {
        ...proposal,
        application: { ...proposal.application, fullName: "other/web" },
      };
      const proposed = await mcp("propose_story_browser_check", {
        proposal: untrusted,
      });
      expect(proposed.error).toBeUndefined();
      const link = new URL(
        JSON.parse(proposed.result.content[0].text).reviewUrl,
      );
      expect(link.origin + link.pathname).toBe(
        `http://web.test/${workspaceId}/artifacts/context/product/stories/submit.md`,
      );
      expect(
        JSON.parse(
          new URLSearchParams(link.hash.slice(1)).get("browserCheck")!,
        ),
      ).toEqual(proposal);
      expect(
        (await mcp("propose_story_browser_check", { proposal }, reviewer)).error
          .code,
      ).toBe(-32001);
      expect(
        (
          await mcp("propose_story_browser_check", {
            proposal: { ...proposal, storyRevision: "c".repeat(40) },
          })
        ).error.code,
      ).toBe(-32602);
      expect(
        JSON.parse(
          (await mcp("get_story_browser_checks", {}, reviewer)).result
            .content[0].text,
        ).attempts,
      ).toEqual([]);
      expect((await post(proposal, reviewer)).statusCode).toBe(403);
      expect(
        (
          await post({
            ...proposal,
            application: { ...proposal.application, revision: "e".repeat(40) },
          })
        ).statusCode,
      ).toBe(409);
      expect(
        (
          await post({
            ...proposal,
            criterion: { ...proposal.criterion, text: "different" },
          })
        ).statusCode,
      ).toBe(409);
      const linked = {
        ...untrusted,
        confirmationId: new URLSearchParams(link.hash.slice(1)).get(
          "confirmationId",
        ),
      };
      const [first, repeated] = await Promise.all([post(linked), post(linked)]);
      expect(first.statusCode, first.body).toBe(201);
      expect(repeated.json()).toEqual(first.json());
      const edited = await post({ ...linked, width: 800 });
      expect(edited.statusCode).toBe(409);
      expect(edited.json().error.code).toBe("confirmation_conflict");
      expect((await get(path, reviewer)).json().attempts).toEqual([
        first.json(),
      ]);
      expect((await get(path, contributor)).json().attempts).toEqual([
        { ...first.json(), confirmationId: linked.confirmationId },
      ]);
      expect(await workspaceCommandCount()).toBe(0);
      const captureArgs = { criterionOffset: proposal.criterion.offset };
      expect(
        (await mcp("capture_preview_screenshot", captureArgs)).error.code,
      ).toBe(-32000);
      expect(first.json()).toMatchObject({
        ...proposal,
        confirmedBy: engineer,
        outcome: "Blocked",
        observation:
          "This application revision has no indexed werkli-draft-preview.json.",
        hasScreenshot: false,
      });
      let png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAYYAAANMAQAAAABwFzezAAAAQElEQVR4nO3BMQEAAADCoPVPbQ0PoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACANwOk2AABTsCd1wAAAABJRU5ErkJggg==",
        "base64",
      );
      const [applicationRun] = await db
        .insert(applicationIndexRuns)
        .values({
          workspaceId,
          connectionId: code!.id,
          revision: applicationRevision,
          sourceUrl: code!.url!,
          sourceRef: "main",
          jobId: randomUUID(),
          status: "completed",
          current: true,
          coverage: {
            totalFileCount: 0,
            indexedFileCount: 0,
            excludedFileCount: 0,
            exclusionCounts: {
              binary: 0,
              generated: 0,
              oversized: 0,
              ignored: 0,
              policyDenied: 0,
              symlink: 0,
            },
          },
        })
        .returning();
      const previewFile = (runId: string, content: string) => ({
        runId,
        path: "werkli-draft-preview.json",
        content,
        byteCount: Buffer.byteLength(content),
        checksum: createHash("sha256").update(content).digest("hex"),
        searchDocument: "",
      });
      await db.insert(indexedApplicationFiles).values({
        ...previewFile(applicationRun!.id, manifest),
        path: "concord-draft-preview.json",
      });
      expect((await get(path, reviewer)).json().previewDefaults).not.toBeNull();
      const [invalidFile] = await db
        .insert(indexedApplicationFiles)
        .values(previewFile(applicationRun!.id, '{"fixture":"live"}'))
        .returning();
      expect((await get(path, reviewer)).json().previewDefaults).toBeNull();
      const invalid = (await post(proposal)).json();
      await db
        .update(storyBrowserChecks)
        .set({ confirmationId: null })
        .where(eq(storyBrowserChecks.id, invalid.id));
      const legacy = await post({
        ...proposal,
        confirmationId: "8a19c78c-c018-57b6-b079-d507e9ad0953",
      });
      expect(legacy.statusCode).toBe(409);
      expect(legacy.json().error.code).toBe("legacy_confirmation_unknown");
      expect(invalid).toMatchObject({
        outcome: "Blocked",
        observation: "The application's werkli-draft-preview.json is invalid.",
      });
      await db
        .update(workspaceMemberships)
        .set({ roles: ["engineer"] })
        .where(
          and(
            eq(workspaceMemberships.workspaceId, workspaceId),
            eq(workspaceMemberships.userId, viewer),
          ),
        );
      expect(
        (await post({ ...linked, expectedActorId: engineer }, reviewer)).json()
          .error.code,
      ).toBe("actor_changed");
      const peer = (await post(linked, reviewer)).json();
      expect(peer).toMatchObject({ confirmedBy: viewer, outcome: "Blocked" });
      expect(peer.id).not.toBe(first.json().id);
      await db
        .update(workspaceMemberships)
        .set({ roles: ["viewer"] })
        .where(
          and(
            eq(workspaceMemberships.workspaceId, workspaceId),
            eq(workspaceMemberships.userId, viewer),
          ),
        );
      expect((await post(linked, reviewer)).statusCode).toBe(403);
      await db
        .update(indexedApplicationFiles)
        .set(previewFile(applicationRun!.id, manifest))
        .where(eq(indexedApplicationFiles.id, invalidFile!.id));
      const second = await post({ ...proposal, width: 420 });
      expect(second.statusCode).toBe(201);
      expect(second.json().id).not.toBe(first.json().id);
      expect(second.json().observation).toBe(
        "The sandboxed command runner is unavailable.",
      );
      ready = true;
      expect(
        (await mcp("capture_preview_screenshot", captureArgs, reviewer)).error
          .code,
      ).toBe(-32001);
      expect(
        (await mcp("capture_preview_screenshot", { criterionOffset: 10000 }))
          .error.code,
      ).toBe(-32602);
      const capture = await mcp("capture_preview_screenshot", captureArgs);
      const steps = [
        { action: "appearance", scheme: "dark" },
        { action: "click", text: "Submit" },
      ];
      const interactive = await mcp("capture_preview_screenshot", {
        ...captureArgs,
        steps,
      });
      const stepped = JSON.parse(interactive.result.content[0].text).proposal;
      expect(stepped.steps).toEqual(steps);
      expect(stepped.action).toContain(JSON.stringify(steps));
      expect(
        (
          await mcp("capture_preview_screenshot", {
            ...captureArgs,
            steps: [{ action: "navigate", url: "https://example.test/" }],
          })
        ).error.code,
      ).toBe(-32602);
      const captureReview = JSON.parse(capture.result.content[0].text);
      expect(captureReview.proposal).toEqual({
        ...proposal,
        action: previewScreenshotAction,
        expected: previewScreenshotExpectation,
        width: 1280,
        height: 720,
      });
      expect(await workspaceCommandCount()).toBe(0);
      expect((await post(linked)).json()).toEqual(first.json());
      const concurrent = { ...proposal, confirmationId: randomUUID() };
      const [pending, replayed] = await Promise.all([
        post(concurrent),
        post(concurrent),
      ]);
      const interrupted = pending.json();
      expect(replayed.json()).toEqual(interrupted);
      expect(await workspaceCommandCount()).toBe(1);
      expect(interrupted.outcome).toBe("Pending");
      await expireQueuedBrowserChecks(db);
      expect(
        (await get(`${path}/${interrupted.id}`, reviewer)).json().outcome,
      ).toBe("Pending");
      await db
        .update(storyBrowserChecks)
        .set({ confirmedAt: sql`now() - interval '16 minutes'` })
        .where(eq(storyBrowserChecks.id, interrupted.id));
      await expireQueuedBrowserChecks(db);
      expect(
        (await get(`${path}/${interrupted.id}`, reviewer)).json(),
      ).toMatchObject({ outcome: "Blocked", hasScreenshot: false });
      const submitted = await post({
        ...proposal,
        action: 'Submit a draft named "Release notes" and reload.',
        expected: "My named draft remains in the list.",
      });
      expect(submitted.statusCode, submitted.body).toBe(201);
      const captured = submitted.json();
      expect(captured.outcome).toBe("Pending");
      const [queued] = await db
        .select()
        .from(jobOutbox)
        .where(
          and(
            eq(jobOutbox.queue, "command-execute"),
            sql`${jobOutbox.payload}->>'commandId' = ${captured.id}`,
          ),
        );
      const job = commandJobSchema.parse(queued?.payload);
      const body = await prepareCommandExecution(db, job);
      if (body?.version !== "command-execution-v1")
        throw Error("Pinned command was not dispatched");
      expect(body.command.command.arguments.slice(-3)).toEqual([
        draftPreviewAction,
        draftPreviewExpectation,
        "Release notes",
      ]);
      expect(body.command.sources).toContainEqual(
        expect.objectContaining({
          kind: "code",
          revision: applicationRevision,
          connectionId: code!.id,
        }),
      );
      const fixtureResult = async () => {
        const output = Buffer.from(
          JSON.stringify({
            id: captured.id,
            revision: applicationRevision,
            viewport: { width: 390, height: 844 },
            outcome: "Passed",
            observation: draftPreviewExpectation,
            draftName: "Release notes",
            screenshot: png.toString("base64"),
          }),
        );
        const artifact = (name: string, bytes: Buffer) => ({
          bucket: store.bucket,
          key: `${body.objectPrefix}/${name}`,
          bytes: bytes.length,
          mediaType: "application/octet-stream",
          checksum: createHash("sha256").update(bytes).digest("hex"),
        });
        const stdout = artifact("stdout", output);
        await store.put(stdout.key, output, stdout.checksum);
        const now = new Date().toISOString();
        return commandResultSchema.parse({
          version: "command-result-v1",
          executionOperationId: job.operationId,
          commandDigest: body.commandDigest,
          verificationDigest: commandBodyDigest(
            `command-verification-v1\n${job.policyDecisionId}\n${job.operationId}\n${commandBodyDigest(JSON.stringify(body))}`,
          ),
          state: "completed",
          reason: "process_exited",
          exitCode: 0,
          signal: null,
          limits: body.command.limits,
          runtime: {
            kind: "rootless-podman",
            imageDigest: `sha256:${"a".repeat(64)}`,
          },
          stdout: { head: "", tail: "", omittedBytes: 0, artifact: stdout },
          stderr: {
            head: "",
            tail: "",
            omittedBytes: 0,
            artifact: artifact("stderr", Buffer.alloc(0)),
          },
          diff: artifact("diff", Buffer.alloc(0)),
          changedFiles: { complete: true, files: [] },
          cleanup: "completed",
          sourceCleanup: "completed",
          startedAt: now,
          completedAt: now,
        });
      };
      const result = guests
        ? commandResultSchema.parse(
            JSON.parse(
              execFileSync(
                process.execPath,
                [join(import.meta.dirname, "../../../tests/guest/signed.mjs")],
                {
                  env: { ...process.env, WERKLI_ARTIFACT_DIR: dir },
                  input: JSON.stringify(body),
                  encoding: "utf8",
                  timeout: 90000,
                },
              ),
            ),
          )
        : await fixtureResult();
      if (guests) {
        expect(result).toMatchObject({
          exitCode: 0,
          cleanup: "completed",
          runtime: { kind: "qemu-kvm" },
        });
        const record = JSON.parse(
          (await store.get(result.stdout.artifact!)).toString(),
        );
        expect(record).toMatchObject({
          outcome,
          observation,
          revision: applicationRevision,
          id: captured.id,
          viewport: { width: 390, height: 844 },
          draftName: "Release notes",
        });
        png = Buffer.from(record.screenshot, "base64");
        expect(png.readUInt32BE(16)).toBe(390);
        expect(png.readUInt32BE(20)).toBe(844);
        console.log(
          applicationRevision,
          result.runtime.imageDigest,
          outcome,
          observation,
        );
      }
      expect(await finishCommandExecution(db, job, result, store)).toBe(true);
      expect(await finishCommandExecution(db, job, result, store)).toBe(false);
      expect(
        (
          await get(
            `/api/workspaces/${workspaceId}/analysis-sessions/${captured.id}`,
            contributor,
          )
        ).statusCode,
      ).toBe(404);
      const imagePath = `${path}/${captured!.id}/screenshot`;
      const evidence = JSON.parse(
        (await mcp("get_story_browser_checks", {}, reviewer)).result.content[0]
          .text,
      );
      expect(evidence.attempts).toContainEqual(
        expect.objectContaining({
          id: captured.id,
          outcome,
          screenshotUrl: `http://web.test${imagePath}`,
        }),
      );
      const resultPath = `${path}/${captured!.id}`;
      expect((await get(resultPath, reviewer)).json()).toMatchObject({
        outcome,
        hasScreenshot: true,
      });
      const image = await get(imagePath, reviewer);
      expect(image.rawPayload).toEqual(png);
      expect(image.headers["cache-control"]).toContain("no-store");
      await db
        .update(indexedApplicationFiles)
        .set(previewFile(applicationRun!.id, '{"fixture":"persistent"}'))
        .where(eq(indexedApplicationFiles.id, invalidFile!.id));
      const getScreenshot = () =>
        mcp(
          "get_browser_check_screenshot",
          { attemptId: captured.id },
          reviewer,
        );
      expect((await getScreenshot()).result.content).toContainEqual({
        type: "image",
        mimeType: "image/png",
        data: png.toString("base64"),
      });
      expect(
        (
          await mcp(
            "get_browser_check_screenshot",
            { attemptId: first.json().id },
            reviewer,
          )
        ).error.code,
      ).toBe(-32004);
      const confirmationId = new URLSearchParams(
        new URL(captureReview.reviewUrl).hash.slice(1),
      ).get("confirmationId");
      expect(captureReview.confirmationId).toBe(confirmationId);
      const captureResponse = await post({
        ...captureReview.proposal,
        confirmationId,
      });
      expect(captureResponse.statusCode, captureResponse.body).toBe(201);
      const captureAttempt = captureResponse.json();
      expect(captureAttempt).toMatchObject({
        outcome: "Pending",
        hasScreenshot: false,
      });
      const [captureCommand] = await db
        .select()
        .from(commandRequests)
        .where(eq(commandRequests.id, captureAttempt.id));
      expect(captureCommand?.request.command.arguments[2]).toBe("required");
      expect(
        JSON.parse(captureCommand!.request.command.arguments[3]!),
      ).toMatchObject({ mode: "screenshot", width: 1280, height: 720 });
      const updatedRevision = "d".repeat(40);
      await db
        .update(repositoryConnections)
        .set({ currentRevision: updatedRevision })
        .where(eq(repositoryConnections.id, code!.id));
      expect((await get(path, reviewer)).json().previewDefaults).toBeNull();
      expect((await post(proposal)).statusCode).toBe(409);
      await db
        .update(applicationIndexRuns)
        .set({ current: false })
        .where(eq(applicationIndexRuns.id, applicationRun!.id));
      const [updatedRun] = await db
        .insert(applicationIndexRuns)
        .values({
          ...applicationRun!,
          id: randomUUID(),
          jobId: randomUUID(),
          revision: updatedRevision,
          current: true,
        })
        .returning();
      await db
        .insert(indexedApplicationFiles)
        .values(previewFile(updatedRun!.id, manifest));
      const nextAttempt = (
        await post({
          ...proposal,
          application: { ...proposal.application, revision: updatedRevision },
        })
      ).json();
      expect(nextAttempt).toMatchObject({
        outcome: "Pending",
        application: { revision: updatedRevision },
      });
      const [nextJob] = await db
        .select()
        .from(jobOutbox)
        .where(
          and(
            eq(jobOutbox.queue, "command-execute"),
            sql`${jobOutbox.payload}->>'commandId' = ${nextAttempt.id}`,
          ),
        );
      const dispatched = await prepareCommandExecution(
        db,
        commandJobSchema.parse(nextJob!.payload),
      );
      if (dispatched?.version !== "command-execution-v1")
        throw Error("Updated preview was not dispatched");
      expect(dispatched.command.sources).toContainEqual(
        expect.objectContaining({
          kind: "code",
          revision: updatedRevision,
          snapshotId: updatedRun!.id,
        }),
      );
      expect(dispatched.command.command.arguments.slice(0, 3)).toEqual([
        "/opt/werkli/browser-qa/draft-preview-check.mjs",
        fixture,
        "required",
      ]);
      const [otherSource] = await db
        .insert(repositoryConnections)
        .values({
          ...context!,
          id: randomUUID(),
          workspaceId: otherId,
        })
        .returning();
      const [otherRun] = await db
        .insert(contextIndexRuns)
        .values({
          ...run!,
          id: randomUUID(),
          workspaceId: otherId,
          connectionId: otherSource!.id,
          jobId: randomUUID(),
        })
        .returning();
      await db.insert(indexedContextArtifacts).values({
        ...story!,
        id: randomUUID(),
        runId: otherRun!.id,
      });
      expect(
        (await get(path.replace(workspaceId, otherId), reviewer)).json()
          .attempts,
      ).toEqual([]);
      expect(
        (await get(imagePath.replace(workspaceId, otherId), reviewer))
          .statusCode,
      ).toBe(404);
      expect(
        (
          await db
            .select()
            .from(indexedContextArtifacts)
            .where(eq(indexedContextArtifacts.id, story!.id))
        )[0],
      ).toEqual(story);
      const next = "c".repeat(40);
      await db
        .update(repositoryConnections)
        .set({ fullName: "drafts/replacement", sourceGeneration: 2 })
        .where(eq(repositoryConnections.id, code!.id));
      const replacement = (await get(path, reviewer)).json().application;
      expect(replacement).toEqual({
        ...nextAttempt.application,
        generation: 2,
        fullName: "drafts/replacement",
      });
      const replacementAttempt = await post({
        ...proposal,
        application: replacement,
      });
      expect(replacementAttempt.statusCode).toBe(201);
      await db
        .update(contextIndexRuns)
        .set({ current: false })
        .where(eq(contextIndexRuns.id, run!.id));
      const [archived] = await db
        .insert(contextIndexRuns)
        .values({
          workspaceId,
          connectionId: context!.id,
          jobId: randomUUID(),
          revision: next,
          status: "completed",
          current: true,
        })
        .returning();
      await db.insert(indexedContextArtifacts).values({
        ...story!,
        id: randomUUID(),
        runId: archived!.id,
        status: "archived",
        markdown: "## Acceptance criteria\n- New wording",
      });
      await db
        .update(repositoryConnections)
        .set({ currentRevision: next })
        .where(eq(repositoryConnections.id, context!.id));
      await db
        .update(repositoryConnections)
        .set({ currentRevision: "d".repeat(40) })
        .where(eq(repositoryConnections.id, code!.id));
      const history = (await get(path, reviewer)).json();
      expect(history.storyRevision).toBe(next);
      expect(history.attempts).toHaveLength(9);
      expect(history.attempts[0]).toMatchObject({ application: replacement });
      expect((await post(linked)).json()).toEqual(first.json());
      for (const attempt of history.attempts.slice(1))
        expect(attempt).toMatchObject({
          storyRevision: revision,
          application: {
            ...proposal.application,
            revision:
              attempt.id === nextAttempt.id
                ? updatedRevision
                : applicationRevision,
          },
          criterion: proposal.criterion,
        });
      expect((await post(proposal)).statusCode).toBe(409);
      await db
        .update(workspaces)
        .set({ capabilities: ["core"] })
        .where(eq(workspaces.id, workspaceId));
      expect((await get(path, reviewer)).statusCode).toBe(403);
      expect((await post(linked)).statusCode).toBe(403);
      expect((await get(imagePath, reviewer)).statusCode).toBe(403);
      expect((await getScreenshot()).error.code).toBe(-32001);
      await db
        .update(workspaces)
        .set({ capabilities: ["core", "product"] })
        .where(eq(workspaces.id, workspaceId));
      expect((await get(imagePath, reviewer)).rawPayload).toEqual(png);
      await db
        .delete(workspaceMemberships)
        .where(
          and(
            eq(workspaceMemberships.workspaceId, workspaceId),
            eq(workspaceMemberships.userId, viewer),
          ),
        );
      expect((await get(path, reviewer)).statusCode).toBe(404);
      expect((await get(resultPath, reviewer)).statusCode).toBe(404);
      expect((await get(imagePath, reviewer)).statusCode).toBe(404);
    } finally {
      await app.close();
      await db
        .delete(commandExecutions)
        .where(eq(commandExecutions.workspaceId, workspaceId));
      await db.execute(
        sql`delete from command_reviews where command_id in (select id from command_requests where workspace_id = ${workspaceId})`,
      );
      await db
        .delete(jobOutbox)
        .where(sql`${jobOutbox.payload}->>'workspaceId' = ${workspaceId}`);
      for (const id of [workspaceId, otherId])
        await db.delete(workspaces).where(eq(workspaces.id, id));
      for (const id of [engineer, viewer])
        await db.delete(users).where(eq(users.id, id));
      await pool.end();
      await rm(dir, { recursive: true });
    }
  },
  guests ? 120000 : 30000,
);
