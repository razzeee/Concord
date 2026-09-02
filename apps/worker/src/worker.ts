import { startWorker } from "./service.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
const stopWorker = await startWorker(databaseUrl, Number(process.env.WORKER_PORT ?? 4101));

async function shutdown() {
  await stopWorker();
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
