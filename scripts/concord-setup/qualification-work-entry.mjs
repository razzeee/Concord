import { operatorWorkOnGuest } from "./qualification-work.mjs";
if (process.getuid() === 0) throw Error("qualification_operator_required");
const chunks = [];
let size = 0;
for await (const bytes of process.stdin) {
  size += bytes.length;
  if (size > 1048576) throw Error("qualification_work_input_unbounded");
  chunks.push(bytes);
}
const input = JSON.parse(Buffer.concat(chunks));
try {
  process.stdout.write(
    JSON.stringify(await operatorWorkOnGuest(input.runId, input.previous)),
  );
} catch {
  process.stderr.write("qualification_operator_work_failed\n");
  process.exitCode = 3;
}
