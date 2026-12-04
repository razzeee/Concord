import { z } from "zod";
import { posix } from "node:path";
import { parseCommandJson } from "./command-json.js";
import {
  bindIdentitySchema,
  fileIdentitySchema,
  mountSchema,
  captureBindMounts,
  fileIdentity,
  filesystemOrigin,
  readMountTable,
  validateMountInventory,
} from "./command-mounts.js";

const hex = z.string().regex(/^[0-9a-f]{64}$/);
const origin = z
  .object({
    root: z.string().startsWith("/").max(4096),
    device: z.string().regex(/^[0-9]+:[0-9]+$/),
    filesystem: z.string().max(128),
    source: z.string().max(4096),
  })
  .strict();
export const attestationExpectedSchema = z
  .object({
    descriptorDigest: hex,
    projectId: z.number().int().positive(),
    filesystemUuid: z.string().uuid(),
    workspace: fileIdentitySchema,
    inputs: z
      .array(
        z
          .object({
            kind: z.enum(["code", "context"]),
            revision: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
            device: z.string().regex(/^[0-9]{1,20}$/),
            inode: z.string().regex(/^[0-9]{1,20}$/),
          })
          .strict(),
      )
      .max(2),
    mounts: z.array(bindIdentitySchema).min(1).max(128),
    runtimeFilesystem: origin,
    containerId: hex,
    canaries: z
      .array(
        z
          .object({
            destination: z.string().startsWith("/inputs/").max(4096),
            identity: fileIdentitySchema,
          })
          .strict(),
      )
      .max(4),
  })
  .strict();
export type AttestationExpected = z.infer<typeof attestationExpectedSchema>;
const report = z
  .object({
    version: z.literal("command-attestation-v2"),
    operation: z.string().uuid(),
    challenge: hex,
    configurationDigest: hex,
    expected: attestationExpectedSchema,
    mounts: z.array(mountSchema).max(256),
    cpu: z.literal("100000 100000"),
    memory: z.literal("536870912"),
    swap: z.literal("0"),
    pids: z.literal("128"),
    uid: z.literal(1000),
    gid: z.literal(1000),
    pid: z.literal(1),
    security: z.array(z.string().max(128)).length(7),
    label: z.string().max(4096),
    seccompFilters: z.number().int().positive(),
    core: z.tuple([z.literal(0), z.literal(0)]),
    namespaces: z
      .array(
        z
          .string()
          .regex(/^(mnt|pid|net|ipc|uts|cgroup|user):\[[0-9]+\]$/)
          .max(128),
      )
      .length(7),
  })
  .strict();

export async function expectedAttestation(
  descriptorDigest: string,
  projectId: number,
  filesystemUuid: string,
  sources: { kind: "code" | "context"; path: string; revision: string }[],
  workspacePath: string,
  socket: string,
  canaries: { path: string; destination: string }[] = [],
): Promise<AttestationExpected> {
  const table = await readMountTable();
  const workspaceMounts = await captureBindMounts(
    table,
    workspacePath,
    "/workspace",
  );
  if (workspaceMounts.length !== 1)
    throw Error("command_workspace_mounts_invalid");
  const mounts = [...workspaceMounts];
  const inputs = [];
  for (const source of sources) {
    mounts.push(
      ...(await captureBindMounts(
        table,
        source.path,
        `/inputs/${source.kind}`,
      )),
    );
    inputs.push({
      kind: source.kind,
      revision: source.revision,
      ...(await fileIdentity(source.path)),
    });
  }
  const runtimeFilesystem = filesystemOrigin(table, socket);
  if (!runtimeFilesystem.root.endsWith("/podman/podman.sock"))
    throw Error("command_runtime_filesystem_unverified");
  runtimeFilesystem.root =
    runtimeFilesystem.root.slice(0, -"/podman/podman.sock".length) || "/";
  return attestationExpectedSchema.parse({
    descriptorDigest,
    projectId,
    filesystemUuid,
    workspace: await fileIdentity(workspacePath),
    inputs,
    mounts,
    runtimeFilesystem,
    containerId: "0".repeat(64),
    canaries: await Promise.all(
      canaries.map(async (c) => ({
        destination: c.destination,
        identity: await fileIdentity(c.path),
      })),
    ),
  });
}
export function containerEnvOrigin(expected: AttestationExpected) {
  return {
    ...expected.runtimeFilesystem,
    root: posix.join(
      expected.runtimeFilesystem.root,
      "containers",
      "overlay-containers",
      expected.containerId,
      "userdata",
      ".containerenv",
    ),
  };
}
export function validateAttestation(
  bytes: Buffer,
  binding: {
    operation: string;
    challenge: string;
    configurationDigest: string;
    expected: AttestationExpected;
  },
) {
  if (bytes.length > 262144) throw Error("command_attestation_invalid");
  const value = report.parse(parseCommandJson(bytes.toString()));
  if (
    binding.expected.mounts.some(
      (m) =>
        m.destination !== "/workspace" &&
        !binding.expected.inputs.some(
          (input) =>
            m.destination === `/inputs/${input.kind}` ||
            m.destination.startsWith(`/inputs/${input.kind}/`),
        ),
    )
  )
    throw Error("command_attestation_invalid");
  if (
    value.operation !== binding.operation ||
    value.challenge !== binding.challenge ||
    value.configurationDigest !== binding.configurationDigest ||
    JSON.stringify(value.expected) !==
      JSON.stringify(attestationExpectedSchema.parse(binding.expected)) ||
    new Set(value.expected.inputs.map((i) => i.kind)).size !==
      value.expected.inputs.length ||
    !value.label.split(":").includes("container_t") ||
    JSON.stringify(value.security) !==
      JSON.stringify([
        "CapInh:0000000000000000",
        "CapPrm:0000000000000000",
        "CapEff:0000000000000000",
        "CapBnd:0000000000000000",
        "CapAmb:0000000000000000",
        "NoNewPrivs:1",
        "Seccomp:2",
      ]) ||
    JSON.stringify(value.namespaces.map((n) => n.split(":")[0])) !==
      JSON.stringify(["mnt", "pid", "net", "ipc", "uts", "cgroup", "user"])
  )
    throw Error("command_attestation_invalid");
  validateMountInventory(
    value.mounts,
    binding.expected.mounts,
    containerEnvOrigin(binding.expected),
  );
  return value;
}
