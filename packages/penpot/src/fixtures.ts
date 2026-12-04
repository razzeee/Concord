// Reduced JSON fixtures matching Penpot 2.17.2 schemas, not captured live responses.
export const ids = {
  file: "22222222-2222-4222-8222-222222222222",
  project: "33333333-3333-4333-8333-333333333333",
  page: "44444444-4444-4444-8444-444444444444",
  board: "55555555-5555-4555-8555-555555555555",
  flow: "66666666-6666-4666-8666-666666666666",
  component: "77777777-7777-4777-8777-777777777777",
  snapshot: "88888888-8888-4888-8888-888888888888",
  shape: "99999999-9999-4999-8999-999999999999",
  library: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  zero: "00000000-0000-0000-0000-000000000000",
};

export function fileFixture() {
  return {
    id: ids.file,
    projectId: ids.project,
    name: "Checkout",
    revn: 42,
    vern: 8,
    version: 67,
    createdAt: "2026-09-01T10:00:00Z",
    modifiedAt: "2026-09-06T11:00:00Z",
    features: ["components/v2"],
    isShared: false,
    hasMediaTrimmed: false,
    commentThreadSeqn: 0,
    permissions: { canRead: true, canEdit: true, type: "membership" },
    data: {
      id: ids.file,
      pages: [ids.page],
      options: { componentsV2: true },
      pagesIndex: {
        [ids.page]: {
          id: ids.page,
          name: "Page 1",
          objects: {
            [ids.zero]: {
              id: ids.zero,
              type: "frame",
              name: "Root Frame",
              parentId: ids.zero,
              frameId: ids.zero,
              shapes: [ids.board],
            },
            [ids.board]: {
              id: ids.board,
              type: "frame",
              name: "",
              parentId: ids.zero,
              frameId: ids.zero,
              shapes: [ids.shape],
              x: 0,
              y: 0,
              width: 800,
              height: 600,
            },
            [ids.shape]: {
              id: ids.shape,
              type: "rect",
              name: "Library instance",
              componentFile: ids.library,
              componentId: ids.component,
              x: 10,
              y: 20,
              width: 100,
              height: 50,
            },
          },
          flows: {
            [ids.flow]: {
              id: ids.flow,
              name: "Purchase",
              startingFrame: ids.board,
            },
          },
        },
      },
      components: {
        [ids.component]: {
          id: ids.component,
          name: "Button",
          mainInstancePage: ids.page,
          mainInstanceId: ids.board,
        },
      },
      pluginData: {
        "concord/test": {
          permissions: "design content, not volatile metadata",
          vern: "keep nested keys",
        },
      },
    },
  };
}

// get-visible-snapshots returns a bare vector, serialized as a JSON array.
export const historyFixture = [
  {
    id: ids.snapshot,
    label: "Before checkout redesign",
    revn: 12,
    version: 67,
    createdAt: "2026-09-02T10:00:00Z",
    modifiedAt: "2026-09-02T10:00:00Z",
    createdBy: "user",
    profileId: "11111111-1111-4111-8111-111111111111",
    lockedBy: null,
    deletedAt: null,
  },
];
