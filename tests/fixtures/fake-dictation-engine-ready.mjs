// A stand-in for the speech engine's process that runs here: it loads any
// model and hears "hello" in any recording, until it is ended.
process.send?.({ type: "native", ok: true });
process.on("message", (message) => {
  if (message.type === "load") process.send?.({ type: "loaded" });
  if (message.type === "transcribe")
    process.send?.({ type: "heard", id: message.id, text: "hello" });
});
setInterval(() => {}, 1_000);
