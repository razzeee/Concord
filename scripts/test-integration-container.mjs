import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { PostgreSqlContainer } from "@testcontainers/postgresql";

const postgres = await new PostgreSqlContainer("postgres:17-alpine")
  .withDatabase("concord_test")
  .withUsername("concord")
  .withPassword(randomUUID())
  .start();

try {
  const url = postgres.getConnectionUri();
  const env = { ...process.env, DATABASE_URL: url, TEST_DATABASE_URL: url };
  for (const script of ["db:migrate", "test:integration"]) {
    const child = spawn("pnpm", [script], { env, stdio: "inherit" });
    const [code] = await once(child, "exit");
    if (code !== 0) throw new Error(`pnpm ${script} failed`);
  }
} finally {
  await postgres.stop();
}
