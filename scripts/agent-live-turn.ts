// An answer and optional immediate Stop through the built runtime. No sign-in
// requests are sent; engines use only credentials they already have.
import { randomUUID } from "node:crypto";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { type EngineId, engineSpec } from "../src/agent/engines.ts";
import type { FromAgent, ToAgent } from "../src/agent/protocol.ts";
import type { AgentView, Entry, OptionView } from "../src/agent/view.ts";
import type { AgentWindowRequest } from "../src/sdk/agent-controls.ts";
import { DEFAULT_CHOICE } from "../src/sdk/agent-state.ts";

/** Catalogues do not carry prices. Restrict paid runs to the known cheapest
 * families, and refuse an unfamiliar catalogue instead of spending on its default. */
export function liveModel(engine: EngineId, values: OptionView["values"]) {
  const pattern =
    engine === "opencode"
      ? /^opencode\/.*-free$/
      : engine === "claude" || engine === "pi"
        ? /haiku/i
        : /mini|luna/i;
  const model = values.find((one) => pattern.test(one.value));
  if (!model)
    throw new Error(
      `No known cheap model for ${engine}: ${values.map((one) => one.value).join(", ")}`,
    );
  return model.value;
}

export function liveEffort(option: OptionView) {
  const order = ["off", "none", "minimal", "min", "low", "medium", "high", "xhigh", "max"];
  const offered = option.values.filter((one) => one.value !== DEFAULT_CHOICE);
  const lowest = order.flatMap((level) => offered.filter((one) => one.value === level))[0];
  if (!lowest)
    throw new Error(`No known lowest effort: ${offered.map((one) => one.value).join(", ")}`);
  return lowest.value;
}

/** What the live turn waited for didn't come in time. */
class TimedOut extends Data.TaggedError("TimedOut")<{ readonly message: string }> {}

export class LiveTurn {
  private view: AgentView | undefined;
  private entries = new Map<string, Entry>();
  private replies = new Map<string, Extract<FromAgent, { type: "quark-agent-done" }>["reply"]>();
  private listeners = new Set<() => void>();
  private failure: Error | undefined;
  readonly send: (message: ToAgent) => void;

  constructor(send: (message: ToAgent) => void) {
    this.send = send;
  }

  receive(message: FromAgent) {
    if (message.type === "view") this.view = message.view;
    if (message.type === "matter-change")
      for (const entry of message.change.entries ?? []) this.entries.set(entry.id, entry);
    if (message.type === "quark-agent-done") this.replies.set(message.id, message.reply);
    for (const listener of this.listeners) listener();
  }

  fail(error: Error) {
    this.failure = error;
    for (const listener of this.listeners) listener();
  }

  private until<A>(what: string, read: () => A | undefined, ms = 180_000): Promise<A> {
    return Effect.runPromise(
      Effect.callback<A, Error>((resume) => {
        const check = () => {
          if (this.failure) {
            this.listeners.delete(check);
            resume(Effect.fail(this.failure));
            return;
          }
          try {
            const value = read();
            if (value !== undefined) {
              this.listeners.delete(check);
              resume(Effect.succeed(value));
            }
          } catch (error) {
            this.listeners.delete(check);
            // What it reads throws only Errors; anything else is the script's bug.
            resume(error instanceof Error ? Effect.fail(error) : Effect.die(error));
          }
        };
        this.listeners.add(check);
        check();
        return Effect.sync(() => {
          this.listeners.delete(check);
        });
      }).pipe(
        Effect.timeoutOrElse({
          duration: ms,
          orElse: () => Effect.fail(new TimedOut({ message: `Timed out: ${what}` })),
        }),
      ),
    );
  }

  private async request(message: ToAgent & { id: string }) {
    this.send(message);
    const reply = await this.until("request answer", () => this.replies.get(message.id));
    this.replies.delete(message.id);
    if (!reply.ok) throw new Error(`${reply.problem.code}: ${reply.problem.message}`);
    return reply.value;
  }

  private window(request: AgentWindowRequest) {
    return this.request({
      type: "conversation",
      id: randomUUID(),
      to: { kind: "matter" },
      item: { kind: "window", request },
    });
  }

  private async say(text: string) {
    const id = randomUUID();
    await this.window({ op: "send", id, text });
    return this.until("turn start", () => {
      const entry = this.entries.get(id);
      if (entry?.kind !== "user") return;
      if (entry.delivery.state === "rejected") throw new Error(JSON.stringify(entry.delivery));
      if (!("turn" in entry.delivery)) return;
      const turn = entry.delivery.turn;
      return [...this.entries.values()].some((one) => one.kind === "start" && one.turn === turn)
        ? turn
        : undefined;
    });
  }

  private end(turn: string) {
    const entry = this.entries.get(turn);
    return entry?.kind === "turn" ? entry : undefined;
  }

  async generate(engine: EngineId, choose: (model: string | undefined) => Promise<unknown>) {
    await this.until("agent ready", () => (this.view ? true : undefined));
    if (this.view?.engines[engine]?.install.state !== "installed") {
      this.send({ type: "install", engine });
      await this.until(
        "engine install",
        () => {
          const install = this.view?.engines[engine]?.install;
          if (install?.state === "failed") throw new Error(JSON.stringify(install.problem));
          return install?.state === "installed" ? true : undefined;
        },
        900_000,
      );
    }
    const catalogue = (await this.request({
      type: "engine-options",
      id: randomUUID(),
      engine,
    })) as { options: OptionView[] };
    const model =
      engine === "claude"
        ? "haiku"
        : engine === "codex"
          ? undefined
          : liveModel(engine, catalogue.options.find((one) => one.id === "model")?.values ?? []);
    if (model === undefined) await this.request({ type: "choose", id: randomUUID(), engine });
    await choose(model);
    const started = Date.now();
    const value = await this.request({
      type: "generate",
      id: randomUUID(),
      installation: "live-generate",
      title: "Live check",
      request: {
        prompt: "Title for: fix the login redirect",
        purpose: "Title",
        schema: {
          type: "object",
          properties: { title: { type: "string" } },
          required: ["title"],
          additionalProperties: false,
        },
      },
    });
    if (
      typeof value !== "object" ||
      value === null ||
      !("title" in value) ||
      typeof value.title !== "string"
    )
      throw new Error("Generation did not return a title");
    console.log(
      `${engine}: model=${model ?? "default"}, outcome=completed, generated=${JSON.stringify(value)}, elapsed=${Date.now() - started}ms`,
    );
  }

  async run(engine: EngineId, stop = true) {
    await this.request({ type: "set-access", id: randomUUID(), access: "own" });
    await this.request({ type: "choose", id: randomUUID(), engine });
    await this.until("engine selection", () =>
      this.view?.session?.engine === engine ? true : undefined,
    );
    const install = () => this.view?.engines[engine]?.install;
    if (install()?.state !== "installed") {
      console.log(`${engine}: downloading`);
      this.send({ type: "install", engine });
      await this.until(
        "engine install",
        () => {
          const state = install();
          if (state?.state === "failed") throw new Error(JSON.stringify(state.problem));
          return state?.state === "installed" ? true : undefined;
        },
        900_000,
      );
    }
    this.send({ type: "open" });
    const connection = await this.until("connection", () => {
      const state = this.view?.session?.connection;
      return state && ["ready", "needsSignIn", "failed", "needsChoice"].includes(state.state)
        ? state
        : undefined;
    });
    if (connection.state !== "ready") throw new Error(JSON.stringify(connection));
    const options = this.view?.session?.options ?? [];
    console.log(`${engine} catalogue: ${JSON.stringify(options)}`);
    const models = options.find((one) => one.id === "model");
    if (!models) throw new Error("No model catalogue");
    const model = engine === "codex" ? models.current : liveModel(engine, models.values);
    // Codex's catalogue has no synthetic "default" value: leaving its model
    // alone uses the same engine default as Generate's unspecified model.
    if (engine !== "codex") {
      await this.window({ op: "set-option", option: "model", value: model });
      await this.until("chosen model", () =>
        this.view?.session?.options.find((one) => one.id === "model")?.current === model
          ? true
          : undefined,
      );
    }
    const fast = this.view?.session?.options.find((one) => one.id === "fast-mode");
    if (fast?.values.some((one) => one.value === "off"))
      await this.window({ op: "set-option", option: fast.id, value: "off" });
    const effort = this.view?.session?.options.find(
      (one) => one.id === engineSpec(engine).effortOption,
    );
    const level = effort ? liveEffort(effort) : "not offered";
    if (effort) await this.window({ op: "set-option", option: effort.id, value: level });
    const started = Date.now();
    const turn = await this.say("Reply with the word ready.");
    const ended = await this.until("answer", () => this.end(turn));
    const answer = [...this.entries.values()]
      .filter((one) => one.kind === "agent" && one.turn === turn)
      .map((one) => (one.kind === "agent" ? one.text : ""))
      .join("\n");
    console.log(
      `${engine}: model=${model}, effort=${level}, outcome=${ended.outcome}, answer=${JSON.stringify(answer)}, elapsed=${Date.now() - started}ms`,
    );
    if (ended.outcome !== "completed" || answer.trim().toLowerCase() !== "ready")
      throw new Error(`Turn failed: ${JSON.stringify(ended)}`);
    if (!stop) return;
    const second = await this.say("Count from one to one thousand, one number per line.");
    if (this.end(second)) throw new Error("Second turn ended before Stop");
    await this.window({ op: "stop" });
    const stopped = await this.until("Stop", () => this.end(second), 15_000);
    if (stopped.outcome !== "cancelled") throw new Error(`Stop failed: ${JSON.stringify(stopped)}`);
    console.log(`${engine}: PASS turn start, answer, turn end and Stop`);
  }
}
