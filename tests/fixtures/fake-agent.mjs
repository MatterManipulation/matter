// A stand-in for the agent process: it records what main sends it, says a
// message is kept, and a report of Matter's written when FAKE_AGENT_WRITES is
// set, ends on either when FAKE_AGENT_DIES is set, as a crash would, says it
// couldn't start, in FAKE_AGENT_FAILS's words, and ends when it is set, says it runs the
// process FAKE_AGENT_OWNS names (for the quark agent FAKE_AGENT_OWNER names,
// when set) and never ends it, fails with nothing to
// catch it on a message when FAKE_AGENT_THROWS is set (with Matter's own
// crash report when it is "reported"), and quits when asked. It opens a
// quark's agent with an empty journal (then ends when FAKE_AGENT_DIES_AFTER_OPEN
// is set; it answers after FAKE_AGENT_OPEN_DELAY_MS when set), closes a
// quark's agents when asked, and ends, as a crash would, when one is asked to
// stop. A message to a quark's agent starts its turn, and one that says "End"
// ends it again. Asked to quit with FAKE_AGENT_QUIT_HOLD set, it says it is
// done only once that file exists. With FAKE_AGENT_LISTENS set, it says an
// engine's server listens at that port as it starts.
import { appendFileSync, existsSync, watch } from "node:fs";
import { dirname } from "node:path";

/** Runs `then` once, as soon as `file` exists: no polling. */
function whenExists(file, then) {
  let done = false;
  const once = () => {
    if (done || !existsSync(file)) return;
    done = true;
    watcher.close();
    then();
  };
  const watcher = watch(dirname(file), once);
  once();
}

/** The starts of trees other computers' agents asked here, by X's ID for
 * each: what each answered, and whether its end is told yet. */
const linked = new Map();

if (process.env.FAKE_AGENT_THROWS === "reported")
  (await import("../../src/agent/crash-report.ts")).reportCrashes();

process.on("message", (message) => {
  appendFileSync(process.env.FAKE_AGENT_LOG ?? "", `${JSON.stringify(message)}\n`);
  // A choice is answered as the agent's is: once its conversation moved, saying so.
  if (message.type === "choose")
    process.send?.({
      type: "quark-agent-done",
      id: message.id,
      reply: { ok: true, value: "applied" },
    });
  const sent =
    message.type === "conversation" && message.item.kind === "window"
      ? message.item.request.op === "send"
      : false;
  if (sent && process.env.FAKE_AGENT_THROWS)
    throw new Error("The conversation's record broke: entries is undefined");
  if (message.type === "start" && process.env.FAKE_AGENT_OWNS)
    process.send?.({
      type: "owned",
      identity: JSON.parse(process.env.FAKE_AGENT_OWNS),
      group: true,
      ...(process.env.FAKE_AGENT_OWNER ? { owner: JSON.parse(process.env.FAKE_AGENT_OWNER) } : {}),
    });
  if (message.type === "start" && process.env.FAKE_AGENT_LISTENS)
    process.send?.({ type: "listening", port: Number(process.env.FAKE_AGENT_LISTENS), open: true });
  if (message.type === "start" && process.env.FAKE_AGENT_FAILS)
    process.send?.(
      {
        type: "failed",
        problem: { code: "AGENT_SETTINGS_UNREADABLE", message: process.env.FAKE_AGENT_FAILS },
      },
      () => process.disconnect(),
    );
  // Another computer's trees, as LinkedTrees answers: a start once per ID,
  // ended where it stands and its end told once it started, and every tree
  // a follow or an Unpair closes.
  if (message.type === "linked") {
    const asked = message.request;
    const answer = (value) =>
      process.send?.({ type: "quark-agent-done", id: message.id, reply: { ok: true, value } });
    if (asked.kind === "start") {
      const known = linked.get(asked.origin.helper);
      if (known) answer(known.answer);
      else {
        const started = { answer: { text: `Started ${asked.origin.helper}`, failed: false } };
        linked.set(asked.origin.helper, started);
        answer(started.answer);
        process.send?.({ type: "linked-changed", device: asked.device });
      }
    } else if (asked.kind === "changes")
      // Each ended where it stands, its end told once; nothing differs once X holds both.
      answer({
        helpers: asked.helpers.flatMap((each) =>
          !linked.has(each.helper)
            ? each.seen === "gone"
              ? []
              : [{ helper: each.helper, standing: "gone", told: [] }]
            : each.taken === "e1" && each.seen === "s-done"
              ? []
              : [
                  {
                    helper: each.helper,
                    standing: {
                      id: "s-done",
                      settled: { state: "done" },
                      runs: { engine: "codex" },
                      asks: { approvals: 0, questions: [] },
                    },
                    told:
                      each.taken === "e1"
                        ? []
                        : [
                            {
                              id: "e1",
                              kind: "ended",
                              state: "done",
                              message: { text: "It answered" },
                            },
                          ],
                  },
                ],
        ),
      });
    else if (asked.kind === "close-device") {
      const closed = [...linked.keys()].map((helper) => ({
        kind: "helper",
        parent: { kind: "computer", device: asked.device, tree: helper },
        helper,
      }));
      linked.clear();
      answer(closed);
    } else if (asked.kind === "apply") answer([]);
    else answer({ text: "", failed: true });
  }
  if (message.type === "quit") {
    const hold = process.env.FAKE_AGENT_QUIT_HOLD;
    if (hold) whenExists(hold, () => process.send?.({ type: "quit-done" }));
    else process.send?.({ type: "quit-done" });
  }
  if (message.type === "quark-agent" && !process.env.FAKE_AGENT_FAILS) {
    if (message.request.op === "stop") process.exit(1);
    if (message.request.op === "send") {
      const change = (running) => ({
        type: "quark-agent-change",
        change: {
          owner: { installation: message.owner.installation, key: message.owner.key },
          seq: running ? 1 : 2,
          settled: true,
          view: {
            running,
            engine: "claude",
            approvals: [],
            questions: [],
            ...(running ? { activity: { state: "working", since: Date.now() } } : {}),
          },
          about: { quark: message.owner.quark, name: "Builder" },
        },
      });
      process.send?.(change(true));
      process.send?.({ type: "quark-agent-done", id: message.id, reply: { ok: true } });
      if (message.request.message.text === "End") process.send?.(change(false));
    }
    if (message.request.op === "open")
      setTimeout(
        () =>
          process.send?.(
            {
              type: "quark-agent-done",
              id: message.id,
              reply: {
                ok: true,
                // Where the agent a get below reads whole stands.
                value: {
                  seq: 0,
                  state: {
                    engine: "claude",
                    connection: "stopped",
                    running: false,
                    settled: true,
                    options: [],
                    commands: [],
                    waiting: [],
                    questions: [],
                    queued: [],
                  },
                },
              },
            },
            () => {
              if (process.env.FAKE_AGENT_DIES_AFTER_OPEN) process.exit(1);
            },
          ),
        Number(process.env.FAKE_AGENT_OPEN_DELAY_MS ?? 0),
      );
    if (message.request.op === "get")
      setTimeout(
        () =>
          process.send?.(
            {
              type: "quark-agent-done",
              id: message.id,
              reply: {
                ok: true,
                // An agent at rest on Claude, as its quark reads it.
                value: {
                  seq: 0,
                  view: {
                    engine: "claude",
                    connection: { state: "stopped" },
                    running: false,
                    options: [],
                    commands: [],
                    approvals: [],
                    questions: [],
                    queued: [],
                  },
                  settled: true,
                  entries: [],
                },
              },
            },
            () => {
              if (process.env.FAKE_AGENT_DIES_AFTER_OPEN) process.exit(1);
            },
          ),
        Number(process.env.FAKE_AGENT_OPEN_DELAY_MS ?? 0),
      );
  }
  if (message.type === "quark-agents-close" && !process.env.FAKE_AGENT_FAILS) {
    process.send?.({ type: "quark-agent-done", id: message.id, reply: { ok: true } });
  }
  if (message.type === "quark-agents-cut-off" && !process.env.FAKE_AGENT_FAILS) {
    process.send?.({ type: "quark-agent-done", id: message.id, reply: { ok: true, value: [] } });
  }
  if (sent) {
    if (process.env.FAKE_AGENT_DIES) process.exit(1);
    process.send?.({ type: "quark-agent-done", id: message.id, reply: { ok: true } });
  }
  if (message.type !== "matter") return;
  if (process.env.FAKE_AGENT_DIES) process.exit(1);
  if (process.env.FAKE_AGENT_WRITES) process.send?.({ type: "reported", id: message.id });
});
