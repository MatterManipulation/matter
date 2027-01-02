import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { engineNamed } from "../../agent/engines.ts";
import { ON_FIELD, onComputerField } from "../../agent/subagents.ts";
import { type AgentEngineOptions, MODEL_OPTION } from "../../sdk/agent-state.ts";
import { matterFailure } from "../../sdk/coded-error.ts";
import { MATTER_TOOLS } from "../../sdk/matter-names.ts";
import { jsonContent } from "../../sdk/mcp-results.ts";
import { type KnownEngine, MainRequests, type PortFailure } from "../ports.ts";
import { matterTool } from "./table.ts";
import { askedThere, computerNamed, thereResult } from "./there.ts";

/** Values each option shows when every engine is listed, and a page's when
 * one is read; and the options an engine shows at most. Every list in an
 * answer is cut, so none passes Matter's answer size: the rest is counted
 * (`more`) and reached by a page or a search. */
const SHORT = 8;
const PAGE = 25;
const OPTIONS = 12;

const enginesInput = Schema.Struct({
  engine: Schema.optionalKey(
    Schema.String.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(128)),
  ).annotate({ description: "One engine read whole, its options' values paged." }),
  search: Schema.optionalKey(
    Schema.String.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(64)),
  ).annotate({ description: "Only values whose ID or name holds this, as models." }),
  page: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(1_000)),
  ).annotate({ description: "With engine, the page of its options' values." }),
  [ON_FIELD]: onComputerField,
});

class UnknownEngine extends matterFailure<UnknownEngine>()("UNKNOWN_ENGINE", {
  fields: { engine: Schema.String },
  message: ({ engine }) => `Matter has no engine ${engine}.`,
  agentGuidance: `Name one ${MATTER_TOOLS.engines} lists without engine.`,
}) {}

/** One engine's options as an agent names them: at most `OPTIONS`, each
 * with the value it runs when nothing is chosen and its values holding
 * `search`, the default first, cut to `size` from `page`, with how many more
 * there are. Models carry their names; other values are their IDs. */
function optionsOf(read: AgentEngineOptions, search: string | undefined, size: number, page = 1) {
  const shown = read.options.slice(0, OPTIONS).map((option) => {
    const found = matching(option.values, search, option.default);
    const start = (page - 1) * size;
    const values = found.slice(start, start + size);
    const more = Math.max(0, found.length - start - size);
    return {
      id: option.id,
      ...(option.default ? { default: option.default } : {}),
      values:
        option.id === MODEL_OPTION
          ? values.map(({ value, name }) => (name === value ? { value } : { value, name }))
          : values.map(({ value }) => value),
      ...(more ? { more } : {}),
    };
  });
  const moreOptions = read.options.length - shown.length;
  return { options: shown, ...(moreOptions > 0 ? { moreOptions } : {}) };
}

/** Values holding `search`, the default first among the rest's order. */
function matching(
  values: readonly { value: string; name: string }[],
  search: string | undefined,
  first: string | undefined,
) {
  const word = search?.toLowerCase();
  const found = word
    ? values.filter((v) => `${v.value} ${v.name}`.toLowerCase().includes(word))
    : values;
  return [...found.filter((v) => v.value === first), ...found.filter((v) => v.value !== first)];
}

/** How an answer whose values were cut says, once, where the rest are: an
 * agent read `more` as all there was. Options past `OPTIONS` no call
 * reaches, so they offer no way. */
const hasMore = (options: readonly { more?: number }[]) => options.some((option) => option.more);
const LISTED_REST = "Name engine, with search or page, to see the rest.";
const pageRest = (page: number) => `Pass page ${page + 1}, or search, to see the rest.`;

/** An engine as the list shows it, before its options. */
const listed = (engine: KnownEngine) => ({
  id: engine.id,
  name: engine.name,
  state: engine.state,
});

/** Matter's tool for the engines, models and options an agent may name.
 * A helper may be on any, its starter's own included. */
export const engineTools = {
  [MATTER_TOOLS.engines]: matterTool<UnknownEngine | PortFailure>()({
    description: `The engines a tool can take (a subagent, a quark's agent or thread), with state, models and options. Without engine it starts nothing; naming one starts it to read it, or at most once a minute to check its sign-in.`,
    input: enginesInput,
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: ({ on, ...input }) =>
      Effect.gen(function* () {
        const asked = {
          ...input,
          ...(input.engine && { engine: engineNamed(input.engine) ?? input.engine }),
        };
        // Another computer's are read there, as its own agents read them.
        const computer = yield* computerNamed(on);
        if (computer) return thereResult(yield* askedThere(computer, MATTER_TOOLS.engines, asked));
        const main = yield* MainRequests;
        const { engine, search, page = 1 } = asked;
        const known = yield* main.engines;
        if (engine === undefined) {
          const read = yield* Effect.forEach(known, (each) =>
            Effect.gen(function* () {
              if (each.state !== "ready") return { engine: listed(each), cut: false };
              const held = yield* main.engineOptions(each.id, true);
              if (!held) return { engine: { ...listed(each), unread: true }, cut: false };
              const shown = optionsOf(held, search, SHORT);
              return { engine: { ...listed(each), ...shown }, cut: hasMore(shown.options) };
            }),
          );
          const engines = read.map((each) => each.engine);
          const cut = read.some((each) => each.cut);
          return jsonContent({ engines, ...(cut ? { rest: LISTED_REST } : {}) });
        }
        const one = known.find((each) => each.id === engine);
        if (!one) return yield* new UnknownEngine({ engine });
        if (one.state !== "ready") return jsonContent(listed(one));
        const read = yield* main.engineOptions(one.id, false);
        if (!read) return jsonContent({ ...listed(one), unread: true });
        const shown = optionsOf(read, search, PAGE, page);
        return jsonContent({
          ...listed(one),
          ...shown,
          ...(hasMore(shown.options) ? { rest: pageRest(page) } : {}),
        });
      }),
  }),
};
