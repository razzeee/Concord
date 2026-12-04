import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evidenceFixture, outputFixture } from "./qualification-fixture.mjs";
import {
  validateQualificationEvidence,
  decodedResult,
  qualificationInputHash,
} from "./qualification.mjs";
import { readCachedMetadata, recordQuery } from "./qualification-candidate.mjs";
import { bytesDigest } from "./plan.mjs";

function fixture() {
  const recipe = {
    version: "concord-fedora-qualification-v1",
    release: "44",
    architecture: "x64",
    podman: "5.8.4",
    crun: "1.28",
    sourceHash: "b".repeat(64),
    buildBytes: 2,
    applicationBytes: 2,
    packages: [],
    images: Object.fromEntries(
      ["postgres", "forgejo", "node", "nginx", "rust", "playwright"].map(
        (k) => [k, `${k}@sha256:${"c".repeat(64)}`],
      ),
    ),
    selinuxPolicyDigest: "c".repeat(64),
    writeBudgets: { "build:api": { role: "build", bytes: 2 } },
    evidence: null,
  };
  recipe.evidence = evidenceFixture(recipe);
  return recipe;
}
test("strict evidence accepts source-bound synthetic fixture", () => {
  const q = fixture();
  assert.equal(validateQualificationEvidence(q), q.evidence);
});
const chronologyCases = JSON.parse(
  await readFile(
    new URL("./qualification-chronology-cases.json", import.meta.url),
    "utf8",
  ),
);
function shiftElapsed(value, offset) {
  if (!value || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value)) {
    if (
      ["startedNs", "endedNs", "firstWriterStartNs", "atNs"].includes(key) &&
      typeof item === "string"
    )
      value[key] = (BigInt(item) + offset).toString();
    else shiftElapsed(item, offset);
  }
}
for (const row of chronologyCases)
  test(`boot shutdown chronology: ${row.name}`, () => {
    const q = JSON.parse(JSON.stringify(fixture()));
    if (row.offset) shiftElapsed(q.evidence, BigInt(row.offset));
    q.evidence.bootMeasurements[0].stopReceipt.atNs = row.offset
      ? (BigInt(row.stopAtNs) + BigInt(row.offset)).toString()
      : row.stopAtNs;
    if (row.valid) assert.equal(validateQualificationEvidence(q), q.evidence);
    else
      assert.throws(
        () => validateQualificationEvidence(q),
        /qualification_evidence_invalid/,
      );
  });
test("captured broker failure cannot be hidden by surrounding passing statuses", () => {
  const q = fixture(),
    body = Buffer.from(
      JSON.stringify({ ok: false, physical_acceptance_passed: false }),
    ),
    header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  const bytes = Buffer.concat([header, body]);
  q.evidence.runs[0].stdout = {
    base64: bytes.toString("base64"),
    bytes: bytes.length,
    sha256: bytesDigest(bytes),
    limitBytes: 1024,
    truncated: false,
  };
  assert.throws(() => validateQualificationEvidence(q));
});
for (const [field, value] of [
  ["ok", false],
  ["ready", false],
  ["physical_acceptance_passed", false],
  ["sourceHash", "wrong"],
  ["hostHash", "wrong"],
  ["planHash", "wrong"],
])
  test(`captured ${field} contradiction refuses despite recomputed output digest`, () => {
    const q = fixture(),
      run = q.evidence.runs[0];
    run.stdout = outputFixture({ ...decodedResult(run), [field]: value });
    assert.throws(() => validateQualificationEvidence(q));
  });
test("a physical receipt from another source refuses with a successful broker result", () => {
  const q = fixture();
  q.evidence.events.find(
    (x) => x.event.id === "physical_acceptance",
  ).event.receipt.sourceHash = "0".repeat(64);
  assert.throws(() => validateQualificationEvidence(q));
});
test("promoted metadata remains bound to the actual invocation input hashes", () => {
  const q = fixture();
  q.provenance.repositories[0].primary.sha256 = "0".repeat(64);
  q.evidence.inputHash = qualificationInputHash(q);
  assert.throws(() => validateQualificationEvidence(q));
});
test("retained acceptance cannot relabel the original physical receipt as a new run", () => {
  const q = fixture();
  const rows = q.evidence.events.filter(
    (x) => x.event.id === "physical_acceptance",
  );
  rows[1].event.receipt = structuredClone(rows[0].event.receipt);
  assert.throws(() => validateQualificationEvidence(q));
});
test("later application samples cannot substitute for missing independent boot measurement", () => {
  const q = fixture();
  delete q.evidence.bootMeasurements;
  assert.throws(() => validateQualificationEvidence(q));
});
for (const [name, mutate] of Object.entries({
  signal: (o) => {
    o.signal = "SIGKILL";
  },
  stderrTruncated: (o) => {
    o.stderr = {
      bytes: 1,
      sha256: "a".repeat(64),
      limitBytes: 8388608,
      truncated: true,
    };
  },
  excessiveBytes: (o) => {
    o.stdout.bytes = 999999999;
  },
  badDigest: (o) => {
    o.stdout.sha256 = "not-a-digest";
  },
  unknown: (o) => {
    o.unchecked = true;
  },
  unknownStream: (o) => {
    o.stdout.unchecked = true;
  },
}))
  test(`native observation rejects ${name}`, () => {
    const q = fixture();
    mutate(
      q.evidence.events.find((r) => r.event.kind === "invocation").event
        .observation,
    );
    assert.throws(() => validateQualificationEvidence(q));
  });
for (const [name, mutate] of Object.entries({
  "old digest-only records": (q) => {
    q.evidence = Object.fromEntries(
      ["packages", "storage", "selinux", "oci", "boot"].map((k) => [
        k,
        "a".repeat(64),
      ]),
    );
  },
  "unknown recipe fields": (q) => {
    q.force = true;
  },
  "unknown evidence fields": (q) => {
    q.evidence.verified = true;
  },
  "unknown stage fields": (q) => {
    q.evidence.runs[0].approved = true;
  },
  "different source": (q) => {
    q.evidence.sourceHash = "d".repeat(64);
  },
  "changed image inputs": (q) => {
    q.images.node = "different";
  },
  "replayed run": (q) => {
    q.evidence.runs[1].id = q.evidence.runs[0].id;
  },
  "cross-host stage": (q) => {
    q.evidence.runs[1].binding.hostHash = "e".repeat(64);
  },
  "failed stage": (q) => {
    q.evidence.runs[1].exitCode = 1;
  },
  "skipped test": (q) => {
    q.evidence.events.find(
      (x) => x.event.id === "physical_acceptance",
    ).event.receipt.tests.skipped = 1;
  },
  "unmeasured budget": (q) => {
    delete q.evidence.measurements["build:api"];
  },
  "budget exceeded": (q) => {
    q.evidence.measurements["build:api"].peakBytes = 3;
  },
  "wrong measurement scope": (q) => {
    q.evidence.measurements["build:api"].scope = "export:api";
  },
  "truncated stdout": (q) => {
    q.evidence.runs[0].stdout.truncated = true;
  },
  "forged stdout digest": (q) => {
    q.evidence.runs[0].stdout.sha256 = "e".repeat(64);
  },
  "wrong output length": (q) => {
    q.evidence.runs[0].stdout.bytes = 1;
  },
  "single CPU": (q) => {
    q.evidence.host.cpus = 1;
  },
  "uncaptured kernel change": (q) => {
    q.evidence.host.kernel = "another-kernel";
  },
}))
  test(`evidence rejects ${name}`, () => {
    const q = fixture();
    mutate(q);
    assert.throws(
      () => validateQualificationEvidence(q),
      /qualification_evidence_invalid/,
    );
  });

test("missing cache is unknown and never calls a package manager", async () => {
  let calls = 0;
  const result = await readCachedMetadata(
    "/nonexistent/concord-qualification-cache",
    () => {
      calls++;
    },
  );
  assert.equal(result.status, "unknown");
  assert.equal(calls, 0);
});
test("empty accessible cache is observed without claiming package resolution", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-cache-"));
  try {
    const result = await readCachedMetadata(root, () => {
      throw Error("unexpected query");
    });
    assert.equal(result.status, "observed");
    assert.deepEqual(result.files, []);
  } finally {
    await rm(root, { recursive: true });
  }
});
test("recorder retains actual nonzero exit code and bounded output", () => {
  const result = recordQuery(["/usr/bin/false"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout.bytes, 0);
  assert.equal(result.stdout.truncated, false);
});
