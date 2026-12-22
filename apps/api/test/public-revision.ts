import { renderStoryPage } from "../src/public-pages.js";

const [, , storyId, id, title, text] = process.argv;
if (!storyId || !id || !title || !text) throw new Error("Missing revision");
const revision = {
  storyId,
  id,
  sequence: 1,
  stableId: "crossings",
  workspaceId: crypto.randomUUID(),
  publishedAt: new Date(),
  withdrawnAt: null,
  document: {
    title,
    type: "story" as const,
    status: "approved" as const,
    text,
    attachments: [],
    relationships: [],
    contributors: [],
    contributorIds: [],
  },
};
process.stdout.write(renderStoryPage(revision, undefined, [revision], [], []));
