import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createGitForgeProvider } from "@concord/git";
import { createApp } from "./app.js";

const outputPath = resolve(process.argv[2] ?? "../web/openapi.json");

const app = await createApp({
  databaseUrl: "postgres://unused@localhost/unused",
  cookieSecure: false,
  webOrigin: "http://localhost",
  repositoryEncryptionKey: "not-in-the-document",
  gitForgeProviderFactory: createGitForgeProvider,
  logger: false,
});

try {
  const response = await app.inject("/api/openapi.json");
  if (response.statusCode !== 200) {
    throw new Error(
      `Failed to export OpenAPI document: HTTP ${response.statusCode}`,
    );
  }
  const document = response.json();
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  console.log(`Exported OpenAPI spec to ${outputPath}`);
} finally {
  await app.close();
}
