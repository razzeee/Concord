import type { CommandPoolInventory } from "./command-pool.js";

export const inventory: CommandPoolInventory = { version: "command-pool-v1", poolId: "11111111-1111-4111-8111-111111111111", daemonId: "daemon", serviceUid: 1234, serviceGid: 1234, subordinateUidStart: 100000, subordinateGidStart: 100000, socket: "/run/user/1234/docker.sock", workspaceRoot: "/srv/workspaces", filesystemUuid: "22222222-2222-4222-8222-222222222222", sourceRoot: "/srv/runner/command-sources", slots: [{ id: "slot-01", path: "/srv/workspaces/slot-01", projectId: 10001, uid: 100999, gid: 100999, bytes: 1073741824 }] };
