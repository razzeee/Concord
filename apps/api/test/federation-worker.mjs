import { startWorker } from "../../worker/src/service.ts";

globalThis.fetch = (url, init) =>
  new Promise((resolve) => {
    process.once("message", (status) =>
      resolve(new Response(null, { status })),
    );
    process.send({
      url,
      headers: Object.fromEntries(init.headers),
      body: init.body,
    });
  });
process.on("disconnect", () => process.exit());
await startWorker(process.env.TEST_DATABASE_URL, 0, {
  encryptionKey: Buffer.alloc(32, 7).toString("base64"),
  federationOrigin: process.argv[2],
  federationLookup: async () => [{ address: "93.184.216.34", family: 4 }],
});
