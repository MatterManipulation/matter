import { CodedError, defineService } from "@matter/sdk";
import { Agents, Call, Copies, defineQuark, Forks, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const Probe = defineService("probe", {
  tell: { input: { text: Schema.String }, output: Schema.String },
  spoof: { output: Schema.String },
  methods: { output: Schema.Unknown },
  failedNews: { output: Schema.Unknown },
  reopenedNews: { output: Schema.Unknown },
  news: { output: Schema.Unknown },
  page: { output: Schema.Unknown },
  failure: { output: Schema.Struct({ code: Schema.String, message: Schema.String }) },
});
class ChatClosing extends CodedError<ChatClosing>()("CHAT_CLOSING", {
  fields: { chat: Schema.String },
  message: ({ chat }) => `${chat} is closing.`,
  guidance: "Fork another chat.",
}) {}
const open = Agents.open({
  key: "chat",
  name: "Chat",
  folder: "/chosen/folder",
  instructions: "Chosen instructions",
});
export default defineQuark({
  services: [Probe, Forks, Copies],
  start: Effect.gen(function* () {
    // The run owns journal updates; its end leaves the conversation in Matter.
    const agent = yield* open;
    return [
      implement(Probe, {
        tell: Effect.fn("Probe.tell")(function* ({ text }) {
          yield* agent.tell(text);
          return agent.key;
        }),
        spoof: () =>
          Agents.open({
            key: "chat",
            name: "Chat",
            folder: "/chosen/folder",
            ...{ installation: "another-installation" },
          }).pipe(
            Effect.match({ onSuccess: () => "accepted", onFailure: (failure) => failure.code }),
          ),
        methods: Effect.fn(function* () {
          const full = yield* Agents.open({
            key: "other",
            name: "Other",
            folder: "/other",
            engine: "codex",
            choices: { model: "chosen" },
            place: "Work",
            access: "read",
          });
          const list = yield* Agents.list;
          const engines = yield* Agents.engines;
          const options = yield* Agents.options("codex");
          yield* full.tell({
            id: "same-message",
            text: "With context",
            context: [{ kind: "text", title: "Context", text: "Chosen context" }],
            gluons: [],
          });
          yield* full.stop();
          yield* full.retry();
          yield* full.setOption("model", "chosen");
          yield* full.switchEngine("claude", "opus");
          yield* full.switchEngine("codex");
          yield* full.delete();
          return { list, engines, options };
        }),
        news: () =>
          agent.changes.pipe(
            Stream.filter(({ value }) => value.state.engine === "codex" || !!value.failure),
            Stream.take(1),
            Stream.runHead,
            Effect.map((value) => (value._tag === "Some" ? value.value : null)),
          ),
        failedNews: () =>
          agent.changes.pipe(
            Stream.filter(({ value }) => !!value.failure),
            Stream.take(1),
            Stream.runHead,
            Effect.map((value) => (value._tag === "Some" ? value.value : null)),
          ),
        reopenedNews: () =>
          agent.changes.pipe(
            Stream.filter(
              ({ value, news }) =>
                "reset" in news && !value.failure && value.state.engine === "codex",
            ),
            Stream.take(1),
            Stream.runHead,
            Effect.map((value) => (value._tag === "Some" ? value.value : null)),
          ),
        page: () => agent.read(0),
        failure: () =>
          agent.tell("refuse").pipe(
            Effect.match({
              onSuccess: () => ({ code: "", message: "" }),
              onFailure: (failure) => ({ code: failure.code, message: failure.message }),
            }),
          ),
      }),
      implement(Forks, {
        fork: Effect.fn("Forks.fork")(function* ({ from, name }) {
          const call = yield* Call;
          if (call.caller.kind !== "matter")
            return yield* Effect.die(new Error("Fork caller isn't Matter"));
          // The hook refuses in the quark's own words, undeclared anywhere.
          if (from === "closing") return yield* new ChatClosing({ chat: name });
          return { key: `${from}-fork`, name: `${name} copy`, place: "Forks" };
        }),
      }),
      implement(Copies, {
        plan: Effect.fn("Copies.plan")(function* ({ agent, helper, starter, name }) {
          const call = yield* Call;
          if (call.caller.kind !== "matter")
            return yield* Effect.die(new Error("Plan caller isn't Matter"));
          if (name === "refuse") return yield* new ChatClosing({ chat: agent });
          return {
            copy: `copy-of-${helper}`,
            folder: name === "relative" ? "copies/one" : `/copies/${agent}`,
            label: "code/row-icons",
            told: `From ${starter ?? "the lead"}. Take it: git merge code/row-icons`,
          };
        }),
        open: Effect.fn("Copies.open")(function* ({ copy }) {
          if (copy === "gone") return yield* new ChatClosing({ chat: copy });
          return { instructions: `Commit in ${copy} before you end.` };
        }),
      }),
    ];
  }),
});
