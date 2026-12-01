import { expect, it } from "@effect/vitest";
import { defineService } from "@matter/sdk";
import { Agents, Call, defineQuark, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { reachableAt } from "../src/quark-host/agent-address.ts";
import { runQuark, startQuark } from "../src/testing/index.ts";
import { CallIdentity, Probe } from "./fixtures/runner-probe/src/service.ts";

const Direct = defineService("direct", {
  identity: {
    output: CallIdentity,
    tool: { title: "Call identity", description: "Reads call identity.", read: true },
  },
});
const definition = defineQuark({
  services: [Direct],
  start: Effect.succeed([
    implement(Direct, {
      identity: Effect.fn(function* () {
        const call = yield* Call;
        return {
          own: call.ownAgent ?? null,
          caller: call.caller.kind,
          agent: call.agent?.kind ?? null,
          id: call.agent?.id ?? null,
        };
      }),
    }),
  ]),
});

it.effect("startQuark stamps outside and own agents for typed and raw tool calls", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(definition);
    expect(yield* quark.agent.call(Direct.identity)).toMatchObject({
      own: null,
      caller: "agent",
      agent: "outside",
      id: expect.any(String),
    });
    const own = yield* quark.ownAgent("scribe").call(Direct.identity);
    expect(own).toMatchObject({
      own: "scribe",
      caller: "agent",
      agent: "quark",
      id: expect.any(String),
    });
    expect(reachableAt(own.id ?? "")).toMatchObject({ kind: "quark", key: "scribe" });
    const raw = yield* quark.ownAgent("scribe").mcp("matter_quark_identity");
    expect(raw.content).toContainEqual({ type: "text", text: JSON.stringify(own) });
    yield* quark.restart;
    expect(yield* quark.ownAgent("scribe").call(Direct.identity)).toEqual(own);
    expect(yield* quark.call(Direct.identity)).toMatchObject({
      own: null,
      caller: "window",
      agent: null,
      id: null,
    });
  }),
);

const Notes = defineService("notes", {
  tellBehind: {
    input: { text: Schema.String },
    output: Schema.String,
    tool: { title: "Tell the agent behind", description: "Tells whoever called." },
  },
  tellMatter: { input: { text: Schema.String } },
  sendBlank: { input: { folder: Schema.String } },
});
const telling = defineQuark({
  services: [Notes],
  start: Effect.succeed([
    implement(Notes, {
      // A handler that goes on without the agent where it can't be told.
      tellBehind: Effect.fn(function* ({ text }) {
        const { agent } = yield* Call;
        if (!agent) return "nobody";
        return yield* Agents.tell(agent, text).pipe(
          Effect.as("told"),
          Effect.catchTag("AGENT_UNAVAILABLE", () => Effect.succeed("unavailable")),
        );
      }),
      tellMatter: ({ text }) => Agents.tell("matter", text),
      // Well typed, and nothing a person wrote: Matter refuses it.
      sendBlank: Effect.fn(function* ({ folder }) {
        const scribe = yield* Agents.open({ key: "scribe", name: "Scribe", folder });
        yield* scribe.send({ id: "blank", text: "" });
      }),
    }),
  ]),
});

it.effect(
  "startQuark answers a tell as main does: its own agent and Matter's hear it, one outside is refused",
  () =>
    Effect.gen(function* () {
      const quark = yield* startQuark(telling);
      expect(yield* quark.agent.call(Notes.tellBehind, { text: "Anyone?" })).toBe("unavailable");
      expect(yield* quark.ownAgent("scribe").call(Notes.tellBehind, { text: "Yours" })).toBe(
        "told",
      );
      yield* quark.call(Notes.tellMatter, { text: "A note waits" });
      expect(quark.agents.messages).toEqual([
        { kind: "quark", key: "scribe", text: "Yours" },
        { kind: "matter", text: "A note waits" },
      ]);
      const without = yield* startQuark(telling, { matterAgent: false });
      expect(
        yield* Effect.flip(without.call(Notes.tellMatter, { text: "A note waits" })),
      ).toMatchObject({ _tag: "AGENT_UNAVAILABLE" });
      expect(without.agents.messages).toEqual([]);
      const unchosen = yield* startQuark(telling, { matterAgent: "no-engine" });
      expect(
        yield* Effect.flip(unchosen.call(Notes.tellMatter, { text: "A note waits" })),
      ).toMatchObject({
        _tag: "AGENT_NO_ENGINE",
        message: "No agent is chosen in Matter yet.",
        guidance: "Choose an agent in Matter, then try again.",
      });
      expect(unchosen.agents.messages).toEqual([]);
    }),
);

it.effect("startQuark refuses an agent request Matter refuses: a message that says nothing", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(telling);
    expect(
      yield* Effect.flip(quark.call(Notes.sendBlank, { folder: quark.dataDir })),
    ).toMatchObject({ _tag: "INVALID_INPUT" });
    expect(quark.agents.messages).toEqual([]);
  }),
);

it.effect("runQuark own-agent typed and raw calls use main's own token stamp", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: "tests/fixtures/runner-probe" });
    expect(yield* quark.agent.call(Probe.provenance)).toMatchObject({
      own: null,
      caller: "agent",
      agent: "outside",
    });
    const own = yield* quark.ownAgent("scribe").call(Probe.provenance);
    expect(own).toMatchObject({ own: "scribe", caller: "agent", agent: "quark" });
    const raw = yield* quark.ownAgent("scribe").mcp("matter_runner-probe_provenance");
    expect(raw.content).toContainEqual({ type: "text", text: JSON.stringify(own) });
  }),
);
