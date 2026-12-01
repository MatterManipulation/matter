// A scripted OpenAI-compatible chat model for recording Pi's traffic: Pi's
// own openai-completions client streams from it. The request's last message
// decides the answer:
//   "run <command>"  calls bash with the command, a new call ID each time
//   "call <tool>"    calls the tool with no arguments
//   "hang"           never answers
//   a tool's result  answers "Done: " and the result's start
//   words after one  (a steer Pi delivered) answers "Heard: " and the words
//   anything else    answers "Hello there."
// Prints the port it listens on.
import http from "node:http";
import { TOOL_NAME_META } from "../../../src/sdk/tool-names.ts";

let calls = 0;
const chunk = (response, delta, finish = null) =>
  response.write(
    `data: ${JSON.stringify({
      id: "chat",
      object: "chat.completion.chunk",
      created: 1,
      model: "scripted",
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`,
  );
const toolCall = (response, name, args) => {
  calls += 1;
  chunk(response, { role: "assistant", content: "" });
  chunk(response, { content: "I'll do it." });
  chunk(response, {
    tool_calls: [
      { index: 0, id: `call_${calls}`, type: "function", function: { name, arguments: "" } },
    ],
  });
  chunk(response, { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] });
  chunk(response, {}, "tool_calls");
};
const answer = (response, words) => {
  chunk(response, { role: "assistant", content: "" });
  for (const piece of words) chunk(response, { content: piece });
  chunk(response, {}, "stop");
};

const server = http.createServer((request, response) => {
  let body = "";
  request.on("data", (data) => {
    body += data;
  });
  request.on("end", () => {
    const { messages, tools } = JSON.parse(body);
    const last = messages.at(-1);
    const said =
      typeof last.content === "string"
        ? last.content
        : (last.content ?? []).map((part) => part.text ?? "").join("");
    response.writeHead(200, { "content-type": "text/event-stream" });
    if (last.role === "user" && said.includes("hang")) return;
    const user = messages.findLast((message) => message.role === "user");
    const userText =
      typeof user?.content === "string"
        ? user.content
        : (user?.content ?? []).map((part) => part.text ?? "").join("");
    const searched =
      last.role === "tool" &&
      messages
        .findLast((message) => message.role === "assistant")
        ?.tool_calls?.some(
          (call) => call.id === last.tool_call_id && call.function.name === "tool_search",
        );
    if ((last.role === "user" || searched) && userText.includes("Board ")) {
      const move = userText.includes("Board move");
      const original = move ? "matter_call-lines_move" : "matter_call-lines_read";
      const tool = tools.find((tool) => tool.function.parameters?.[TOOL_NAME_META] === original);
      if (tool) toolCall(response, tool.function.name, move ? { card: "c2", to: "Testing" } : {});
      else
        toolCall(response, "tool_search", {
          query: move ? "Moves card to column" : "Every card title column",
          limit: 1,
        });
    } else if (last.role === "user" && said.includes("run "))
      toolCall(response, "bash", { command: said.slice(said.indexOf("run ") + 4).trim() });
    else if (last.role === "user" && said.includes("call "))
      toolCall(response, said.slice(said.indexOf("call ") + 5).trim(), {});
    else if (last.role === "user" && messages.at(-2)?.role === "tool")
      answer(response, ["Heard: ", said]);
    else if (last.role === "tool") answer(response, ["Done: ", String(last.content).slice(0, 40)]);
    else answer(response, ["Hello", " there."]);
    response.write(
      `data: ${JSON.stringify({
        id: "chat",
        object: "chat.completion.chunk",
        created: 1,
        model: "scripted",
        choices: [],
        usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
      })}\n\n`,
    );
    response.end("data: [DONE]\n\n");
  });
});
server.listen(0, "127.0.0.1", () => console.log(server.address().port));
