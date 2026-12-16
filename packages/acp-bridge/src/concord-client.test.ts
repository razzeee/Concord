import fc from "fast-check";
import { expect, test } from "vitest";
import { consumeSseStream, type SseEvent } from "./concord-client.js";

test("Workbench events survive arbitrary stream chunk boundaries", async () => {
  const payloads = fc.array(fc.string({ unit: "grapheme" }), {
    minLength: 1,
    maxLength: 8,
  });
  await fc.assert(
    fc.asyncProperty(
      payloads,
      fc.constantFrom("\r\n", "\n", "\r"),
      fc.array(fc.integer({ min: 1, max: 32 }), { minLength: 1 }),
      async (messages, newline, sizes) => {
        const expected = messages.map((message) => ({
          event: "update",
          data: JSON.stringify({ message }),
        }));
        const bytes = new TextEncoder().encode(
          expected
            .map(({ data }) =>
              [": heartbeat", "event: update", `data: ${data}`, "", ""].join(
                newline,
              ),
            )
            .join(""),
        );
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            let offset = 0;
            let index = 0;
            while (offset < bytes.length) {
              const end = offset + sizes[index++ % sizes.length]!;
              controller.enqueue(bytes.subarray(offset, end));
              offset = end;
            }
            controller.close();
          },
        });
        const actual: SseEvent[] = [];
        await consumeSseStream(stream, (event) => {
          actual.push(event);
        });
        expect(actual).toEqual(expected);
      },
    ),
  );
});
