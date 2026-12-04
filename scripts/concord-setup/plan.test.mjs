import { test } from "node:test";
import { requiredWriteSteps } from "./images.mjs";
import {
  artifactStorageFixture,
  evidenceFixture,
} from "./qualification-fixture.mjs";
import assert from "node:assert/strict";
import {
  planInstallation,
  digest,
  validatePlan,
  reserveStorage,
  chooseAccount,
} from "./plan.mjs";

test("preview binds exact defaults, has no secrets, and refuses unknown qualification", () => {
  const facts = {
    os: "fedora",
    cpus: 2,
    packages: [],
    occupiedPorts: [],
    reserved: [],
  };
  const plan = planInstallation(facts, null, {
    commit: "a".repeat(40),
    manifest: [],
  });
  assert.equal(plan.version, "concord-install-plan-v1");
  assert.equal(plan.deployment.project, "concord-pilot");
  assert.equal(plan.storage.bytes, 17179869184);
  assert.deepEqual(
    plan.storage.slots.map((s) => [s.id, s.projectId, s.bytes]),
    [
      ["slot-01", 10001, 1073741824],
      ["slot-02", 10002, 1073741824],
      ["slot-03", 10003, 1073741824],
      ["slot-04", 10004, 1073741824],
    ],
  );
  assert.equal(plan.executable, false);
  assert.ok(plan.blockers.includes("fedora_recipe_unqualified"));
  assert.equal(
    digest(plan),
    digest(
      planInstallation(facts, null, { manifest: [], commit: "a".repeat(40) }),
    ),
  );
  assert.throws(() => validatePlan({ ...plan, shell: "id" }), /plan_fields/);
});

test("reservations share physical free space including Btrfs subvolumes", () => {
  assert.deepEqual(
    reserveStorage([
      { path: "/backing", filesystem: "btrfs:one", available: 60, bytes: 16 },
      { path: "/sources", filesystem: "btrfs:one", available: 55, bytes: 34 },
      { path: "/docker", filesystem: "btrfs:one", available: 60, bytes: 10 },
    ]),
    [
      {
        filesystem: "btrfs:one",
        available: 55,
        required: 60,
        remaining: -5,
        paths: ["/backing", "/docker", "/sources"],
      },
    ],
  );
});

test("account selection excludes host IDs, numeric subid owners and overlapping ranges", () => {
  const result = chooseAccount({
    users: [{ name: "other", uid: 999 }],
    groups: [{ name: "other", gid: 998 }],
    subuids: [{ owner: "999", start: 100000, count: 65536 }],
    subgids: [{ owner: "other", start: 100000, count: 131072 }],
  });
  assert.equal(result.uid, 998);
  assert.equal(result.gid, 999);
  assert.equal(result.subuidStart, 165536);
  assert.equal(result.subgidStart, 231072);
  assert.throws(
    () =>
      chooseAccount({
        users: [{ name: "concord-runner", uid: 222 }],
        groups: [],
        subuids: [],
        subgids: [],
      }),
    /account_conflict/,
  );
});

test("primary GIDs in passwd reserve IDs even without a group record", () => {
  const account = chooseAccount({
    users: [
      { name: "orphan-primary", uid: 2000, gid: 999 },
      { name: "range-primary", uid: 2001, gid: 100999 },
    ],
    groups: [],
    subuids: [],
    subgids: [],
  });
  assert.notEqual(account.gid, 999);
  assert.ok(account.subgidStart > 100999);
});

test("qualified observations yield an exact plan; package changes and capacity conflicts refuse it", () => {
  const source = {
    commit: "a".repeat(40),
    manifest: [
      { path: "Dockerfile", bytes: 1, mode: 420, sha256: "b".repeat(64) },
    ],
    helperDigest: "c".repeat(64),
    dirty: false,
  };
  const recipe = {
    version: "concord-fedora-qualification-v1",
    release: "test-release",
    architecture: "x64",
    podman: "5.8.4",
    crun: "1.28",
    sourceHash: digest(source.manifest),
    buildBytes: 10737418240,
    applicationBytes: 10737418240,
    packages: [
      {
        name: "podman",
        nevra: "podman-5.8.4-1.x86_64",
        sha256: "d".repeat(64),
        repository: "qualified",
        signer: "qualified-key",
      },
    ],
    images: Object.fromEntries(
      ["postgres", "forgejo", "node", "nginx", "rust"].map((k) => [
        k,
        `${k}@sha256:${"e".repeat(64)}`,
      ]),
    ),
    evidence: Object.fromEntries(
      ["packages", "storage", "selinux", "oci", "boot"].map((k) => [
        k,
        "f".repeat(64),
      ]),
    ),
  };
  const filesystem = { filesystem: "test-fs", available: 107374182400 };
  recipe.images.playwright = `playwright@sha256:${"e".repeat(64)}`;
  recipe.writeBudgets = Object.fromEntries(
    Object.entries(requiredWriteSteps(recipe.images)).map(([key, role]) => [
      key,
      { role, bytes: 2 },
    ]),
  );
  for (const role of ["build", "application"]) {
    const keys = Object.keys(recipe.writeBudgets).filter(
      (key) => recipe.writeBudgets[key].role === role,
    );
    recipe.writeBudgets[keys[0]].bytes +=
      recipe[`${role}Bytes`] - keys.length * 2;
  }
  recipe.selinuxPolicyDigest = "e".repeat(64);
  recipe.packages[0].signer = "abcd";
  recipe.evidence = evidenceFixture(recipe);
  const facts = {
    operator: {
      uid: 1000,
      gid: 1000,
      groups: [1000],
      home: "/home/operator",
      name: "operator",
    },
    os: "fedora",
    release: "test-release",
    architecture: "x64",
    cpus: 2,
    systemd: true,
    cgroupV2: true,
    selinux: "Enforcing",
    docker: {
      id: "test-daemon",
      endpoint: "unix:///var/run/docker.sock",
      context: "test",
      root: "/var/lib/docker",
      compose: "2.24.4",
    },
    accounts: { users: [], groups: [], subuids: [], subgids: [] },
    packages: [],
    packageTransactionDigest: digest(recipe.packages),
    privilegedInspection: { fixture: true },
    filesystems: {
      backing: filesystem,
      source: filesystem,
      build: filesystem,
      application: filesystem,
    },
    occupiedPorts: [],
    reserved: [],
  };
  Object.assign(facts, artifactStorageFixture());
  facts.privilegedInspection.selinuxPolicyDigest = recipe.selinuxPolicyDigest;
  facts.kernel = recipe.evidence.host.kernel;
  const plan = planInstallation(facts, { recipes: [recipe] }, source);
  assert.deepEqual(plan.blockers, ["package_installation_decision_required"]);
  assert.equal(plan.executable, false);
  assert.equal(validatePlan(plan), plan);
  assert.equal(plan.storage.reservations[0].required, 75161927680);
  const installedFacts = {
    ...facts,
    packages: recipe.packages.map(({ name, nevra }) => ({ name, nevra })),
  };
  delete installedFacts.packageTransactionDigest;
  const installed = planInstallation(
    installedFacts,
    { recipes: [recipe] },
    source,
  );
  assert.deepEqual(installed.packages, []);
  assert.deepEqual(installed.blockers, []);
  assert.equal(installed.executable, true);
  assert.ok(
    planInstallation(
      { ...installedFacts, applicationFilesystemId: "deca" },
      { recipes: [recipe] },
      source,
    ).blockers.includes("artifact_filesystem_unverified"),
  );
  const { owner, acl } = facts.artifactDirectory;
  const invalidDirectories = [
    null,
    { owner: 2222, acl },
    { owner, acl: ["user::rwx"] },
    {
      owner,
      acl: acl.map((entry) => entry.replace("other::---", "other::rwx")),
    },
    { owner, acl: [...acl, "user:2222:rwx"] },
    { owner, acl: [...acl, "default:group:2222:rwx"] },
    { owner, acl: acl.filter((entry) => entry !== "default:user:999:rwx") },
    { owner, acl: acl.map((entry) => entry.replace("mask::rwx", "mask::r-x")) },
  ];
  for (const artifactDirectory of invalidDirectories) {
    const blocked = planInstallation(
      { ...installedFacts, artifactDirectory },
      { recipes: [recipe] },
      source,
    );
    assert.ok(blocked.blockers.includes("artifact_directory_acl_required"));
    assert.equal(blocked.executable, false);
  }
  assert.ok(
    planInstallation(
      { ...facts, packages: [{ name: "podman", nevra: "other-version" }] },
      { recipes: [recipe] },
      source,
    ).blockers.includes("package_replacement_forbidden"),
  );
  assert.ok(
    planInstallation(
      { ...facts, packageTransactionDigest: "0".repeat(64) },
      { recipes: [recipe] },
      source,
    ).blockers.includes("package_installation_decision_required"),
  );
  assert.throws(
    () => validatePlan({ ...plan, operations: [{ id: "shell", sequence: 0 }] }),
    /plan_content/,
  );
});
