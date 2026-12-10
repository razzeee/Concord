import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";

export async function startDraftPreview(fixture) {
  console.log("Starting the disposable draft preview");
  const html = await readFile(new URL("./draft-preview.html", import.meta.url));
  const contributor = fixture === "missing" ? null : "Disposable contributor";
  const drafts =
    fixture === "preexisting" ? [" Disposable  contributor draft "] : [];
  const server = createServer(async (request, reply) => {
    if (request.method === "GET" && request.url === "/")
      return reply.writeHead(200, { "content-type": "text/html" }).end(html);
    reply.setHeader("content-type", "application/json");
    if (request.method === "GET" && request.url === "/drafts")
      return reply.end(
        JSON.stringify({
          contributor,
          drafts,
          largeCapture: fixture === "large-capture",
        }),
      );
    if (request.method !== "POST" || request.url !== "/drafts")
      return reply.writeHead(404).end();
    if (!contributor) return reply.writeHead(403).end();
    if (fixture === "rejected") return reply.writeHead(422).end();
    let name = "";
    for await (const chunk of request) {
      name += chunk;
      if (name.length > 200) return reply.writeHead(413).end();
    }
    if (!name.trim()) return reply.writeHead(400).end();
    if (fixture === "persistent" || fixture === "large-capture")
      drafts.push(name);
    return reply.writeHead(201).end(JSON.stringify({ name }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}
