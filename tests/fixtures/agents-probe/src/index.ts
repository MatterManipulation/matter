import { CodedError, defineService } from "@matter/sdk";
import { Agents, Call, Copies, defineQuark, Forks, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const Probe = defineService("probe", {
  tell: { input: { text: Schema.String }, output: Schema.String },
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
