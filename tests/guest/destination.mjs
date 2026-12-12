import { createServer } from "node:net";
import { createInterface } from "node:readline";

const replies = createInterface({ input: process.stdin });
let busy = false;
const server = createServer((client) => {
  let request = Buffer.alloc(0);
  client.on("error", () => client.destroy());
  client.on("data", (chunk) => {
    request = Buffer.concat([request, chunk]);
    if (request.length > 4096) return client.destroy();
    const end = request.indexOf(10);
    if (end < 0) return;
    client.pause();
    if (busy) return client.end('{"status":403}');
    busy = true;
    replies.once("line", (reply) => {
      busy = false;
      client.end(reply);
    });
    process.stdout.write(request.subarray(0, end + 1));
  });
});
server.maxConnections = 8;
server.listen(process.argv[2], () => console.log("ready"));
