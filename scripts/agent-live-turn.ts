// An answer and optional immediate Stop through the built runtime. No sign-in
// requests are sent; engines use only credentials they already have.
import { randomUUID } from "node:crypto";
import { type EngineId, engineSpec } from "../src/agent/engines.ts";
import type { OptionView } from "../src/agent/view.ts";
import { DEFAULT_CHOICE } from "../src/sdk/agent-state.ts";
import { LiveAgent, WAITS } from "./agent-live-checks.ts";

/** Catalogues do not carry prices. Restrict paid runs to the known cheapest
 * families, and refuse an unfamiliar catalogue instead of spending on its default. */
function liveModel(engine: EngineId, values: OptionView["values"]) {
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

function liveEffort(option: OptionView) {
  const order = ["off", "none", "minimal", "min", "low", "medium", "high", "xhigh", "max"];
  const offered = option.values.filter((one) => one.value !== DEFAULT_CHOICE);
  const lowest = order.flatMap((level) => offered.filter((one) => one.value === level))[0];
  if (!lowest)
    throw new Error(`No known lowest effort: ${offered.map((one) => one.value).join(", ")}`);
  return lowest.value;
}

export class LiveTurn extends LiveAgent {
  /** Sends `text`, and answers its turn once that turn has started. */
  private async startedBy(text: string) {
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

  async generate(engine: EngineId, choose: (model: string | undefined) => Promise<unknown>) {
    await this.until("agent ready", () => (this.view ? true : undefined));
    await this.installed(engine);
    const catalogue = (await this.ask({
      type: "engine-options",
      engine,
    })) as { options: OptionView[] };
    const model =
      engine === "claude"
        ? "haiku"
        : engine === "codex"
          ? undefined
          : liveModel(engine, catalogue.options.find((one) => one.id === "model")?.values ?? []);
    if (model === undefined) await this.ask({ type: "choose", engine });
    await choose(model);
    const started = Date.now();
    const value = await this.ask({
      type: "generate",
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
    await this.ask({ type: "set-access", access: "own" });
    await this.ask({ type: "choose", engine });
    await this.until("engine selection", () =>
      this.view?.session?.engine === engine ? true : undefined,
    );
    await this.installed(engine);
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
    const turn = await this.startedBy("Reply with the word ready.");
    const ended = await this.until("answer", () => this.ended(turn));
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
    const second = await this.startedBy("Count from one to one thousand, one number per line.");
    if (this.ended(second)) throw new Error("Second turn ended before Stop");
    await this.window({ op: "stop" });
    const stopped = await this.until("Stop", () => this.ended(second), WAITS.stop);
    if (stopped.outcome !== "cancelled") throw new Error(`Stop failed: ${JSON.stringify(stopped)}`);
    console.log(`${engine}: PASS turn start, answer, turn end and Stop`);
  }
}
