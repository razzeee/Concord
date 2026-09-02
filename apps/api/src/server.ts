import { createApp } from "./app.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");

const webOrigin = process.env.WEB_ORIGIN ?? "http://localhost:5173";
const cookieSecure = process.env.COOKIE_SECURE !== "false";
const app = await createApp({ databaseUrl, webOrigin, cookieSecure });

await app.listen({ host: "0.0.0.0", port: Number(process.env.API_PORT ?? 4100) });

async function shutdown() {
  await app.close();
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
