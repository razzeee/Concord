import process from "node:process";
import { startDraftPreview } from "/inputs/code/draft-preview.mjs";

const server = await startDraftPreview(process.argv[2]);
process.send({ port: server.address().port });
