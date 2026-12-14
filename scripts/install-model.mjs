import { createServer } from "node:http";

const calls = [];
createServer(async (req, res) => {
  if (req.url === "/calls") return res.end(JSON.stringify(calls));
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const { model, messages } = JSON.parse(Buffer.concat(chunks).toString());
  const result = messages.find((m) => m.tool_call_id === "call_install");
  const scheduled = messages.some(
    (m) =>
      m.role === "user" &&
      JSON.stringify(m.content).includes("Check the installation"),
  );
  calls.push(
    scheduled ? "run" : result ? JSON.parse(result.content) : "question",
  );
  res.writeHead(200, { "content-type": "text/event-stream" });
  function send(delta, finish_reason) {
    res.write(
      `data: ${JSON.stringify({
        id: "chatcmpl-install",
        object: "chat.completion.chunk",
        model,
        choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`,
    );
  }
  if (scheduled || result) {
    send(
      { role: "assistant", content: scheduled ? "Checked." : "Blue selected." },
      "stop",
    );
  } else {
    const questions = [
      {
        id: "color",
        header: "Color",
        question: "Which color?",
        options: [{ label: "Blue" }, { label: "Green" }],
      },
    ];
    send(
      {
        role: "assistant",
        tool_calls: [
          {
            index: 0,
            id: "call_install",
            type: "function",
            function: {
              name: "question",
              arguments: JSON.stringify({ questions }),
            },
          },
        ],
      },
      null,
    );
    send({}, "tool_calls");
  }
  res.end("data: [DONE]\n\n");
}).listen(8081, "0.0.0.0");
