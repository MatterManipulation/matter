type LiveEngineId = "claude" | "codex";

// What `pnpm agent:live` checks of each engine, from what the agent process
// sends main: `agent-live.ts` plays main around it, and tests drive it with a
// stub of the agent process.
import { randomUUID } from "node:crypto";
import type { QuarkAgentSnapshot } from "../src/agent/conversation-news.ts";
import { engineSpec } from "../src/agent/engines.ts";
import type {
  AnsweredRequest,
  AppDocument,
  AppRequest,
  FromAgent,
  QuarkAgentRequest,
  ToAgent,
} from "../src/agent/protocol.ts";
import type { QuarkAgentOwner } from "../src/agent/quark-sessions.ts";
import type { AgentView, Entry, SessionView } from "../src/agent/view.ts";
import { reviewRequest } from "../src/renderer/review-request.ts";
import type { AgentWindowRequest } from "../src/sdk/agent-controls.ts";
import type { QuarkReview } from "../src/sdk/desktop.ts";

/** How long each wait lasts: an engine's reply, its install, its commands, a stopped turn. */
export const WAITS = { reply: 180_000, install: 900_000, commands: 30_000, stop: 15_000 };

/** One check of one engine, and what it saw. */
export interface Check {
  engine: LiveEngineId;
  name: string;
  ok: boolean;
  detail: string;
}

/** What the probe asks: the engine calls the one tool, and says what it returned. */
const PROBE_TEXT = "Call the matter_live_probe tool, then reply with exactly the text it returned.";

const QUARK_PROBE_TEXT =
  "Run `pwd` in the shell without changing directory. Call matter_live_probe with folder set to that output, then reply with exactly the text it returned.";
const LONG_TEXT =
  "Call matter_live_probe with hold set to true. Wait for its result, then say done.";
/** Asks for some thought, so an engine shows its thinking. */
const THINK_TEXT =
  "Work it out before answering: a train leaves at 9:47 and the trip takes 2 h 38 min, with a 17 min stop. When does it arrive? Answer with the time alone.";
const PLAN_TEXT =
  "Plan how you would add a file NOTES.md saying hello. Propose the plan; don't change anything yet.";
/** The probe's MCP App: its resource, its document, and what shows it,
 * through Matter's own server, where it never draws, and through the probe's
 * as another server of the conversation's folder. */
export const APP_RESOURCE = "ui://live/probe";
export const APP_DOCUMENT = "<!doctype html><p>Probe app</p>";
const APP_TEXT =
  "Call the matter server's matter_live_app tool, then reply with exactly the text it returned.";
export const OUTSIDE_SERVER = "probe";
const OUTSIDE_APP_TEXT =
  "Call the probe server's matter_live_app tool, then reply with exactly the text it returned.";
/** The engines that read the probe's server from the conversation's folder:
 * Codex reads a folder's servers only for a project the person trusted. */
const OUTSIDE_ENGINES: readonly LiveEngineId[] = ["claude"];
const SUBAGENT_TEXT =
  "Use a subagent (the Task tool) to find out the current directory, then reply with what it found.";
/** A subagent on `engine`, through the tool Matter gives the other engine for it. */
const crossSubagentText = (engine: LiveEngineId) =>
  `Start one ${engineSpec(engine).title} subagent with your subagent tool, described as "Current folder", asking it to reply with the current directory's full path and nothing else. Its answer comes later as a message: end your turn now, and when it comes, reply with what it found.`;
/** A subagent that waits long enough to be stopped: on `engine`'s tool, or the agent's own kind. */
const waitingSubagentText = (engine: LiveEngineId | undefined) =>
  `${engine ? `Start one ${engineSpec(engine).title} subagent with your subagent tool` : "Start one subagent of your own engine's kind, never one on another engine"}, described as "Long wait", whose whole task is to run the shell command \`sleep 300\` and report when it ends. Don't run the command yourself. End your turn without waiting for it.`;

export interface QuarkProbe {
  folder: string;
  token: string;
  word: string;
  calledFromFolder(): boolean;
}

type QuarkReply = Extract<FromAgent, { type: "quark-agent-done" }>["reply"];
/** A request without its ID, kind by kind. */
type Unnamed<Request> = Request extends unknown ? Omit<Request, "id"> : never;
type QuarkRequest = Unnamed<
  Extract<
    ToAgent,
    { type: "quark-agent" | "quark-agents-close" | "conversation" | AnsweredRequest }
  >
>;

/** Main's side of the agent process: what it last said, and the checks run on it. */
export class LiveAgent {
  private view: AgentView | undefined;
  private entries = new Map<string, Entry>();
  private waiters = new Set<() => void>();
  private asked = new Map<string, (reply: QuarkReply) => void>();
  private quark:
    | {
        owner: QuarkAgentOwner;
        entries: Map<string, Entry>;
        settled?: boolean;
        view?: SessionView;
      }
    | undefined;
  private failure: Error | undefined;

  readonly send: (message: ToAgent) => void;
  private readonly waits: typeof WAITS;
  /** The one part to check after the handshake and the probe, when not all. */
  private readonly only: "apps" | "subagents" | undefined;

  // Fields of their own: Node runs this file by stripping its types, and
  // parameter properties aren't types alone.
  constructor(send: (message: ToAgent) => void, waits = WAITS, only?: "apps" | "subagents") {
    this.send = send;
    this.waits = waits;
    this.only = only;
  }

  /** A message from the agent process: what the checks read. */
  receive(message: FromAgent): void {
    if (message.type === "view") this.view = message.view;
    if (message.type === "matter-change")
      for (const one of message.change.entries ?? []) this.entries.set(one.id, one);
    if (message.type === "quark-agent-done") this.asked.get(message.id)?.(message.reply);
    if (message.type === "quark-agent-change") {
      const { owner, entries, settled, view } = message.change;
      const quark = this.quark;
      if (quark?.owner.installation === owner.installation && quark.owner.key === owner.key) {
        for (const entry of entries ?? []) quark.entries.set(entry.id, entry);
        if (settled !== undefined) quark.settled = settled;
        if (view) quark.view = view;
      }
    }
    for (const waiter of this.waiters) waiter();
  }

  fail(error: Error): void {
    this.failure = error;
    for (const waiter of this.waiters) waiter();
  }

  /** Resolves once `check` gives a value, or fails after `ms`. */
  private until<T>(what: string, check: () => T | undefined, ms = this.waits.reply) {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(test);
        reject(new Error(`timed out waiting for ${what}`));
      }, ms);
      const test = () => {
        if (this.failure) {
          clearTimeout(timer);
          this.waiters.delete(test);
          reject(this.failure);
          return;
        }
        const value = check();
        if (value === undefined) return;
        clearTimeout(timer);
        this.waiters.delete(test);
        resolve(value);
      };
      this.waiters.add(test);
      test();
    });
  }

  private listed<Kind extends Entry["kind"]>(kind: Kind, entries = this.entries) {
    return [...entries.values()].filter(
      (one): one is Extract<Entry, { kind: Kind }> => one.kind === kind,
    );
  }

  /** What Matter's agent's window asks, answered once done. */
  private window(request: AgentWindowRequest) {
    return this.ask({
      type: "conversation",
      to: { kind: "matter" },
      item: { kind: "window", request },
    });
  }

  /** The person's message, sent as main sends it, as the conversation wrote
   * it: a new entry, so no other engine's run, nor an earlier one, answers
   * for it. */
  private async said(text: string) {
    const before = new Set(this.entries.keys());
    await this.window({ op: "send", id: randomUUID(), text });
    return this.until("the message's entry", () =>
      this.listed("user").find((one) => !before.has(one.id) && one.text === text),
    );
  }

  /** The person's message, once it went as a turn of its own: with that turn. */
  private async say(text: string) {
    const entry = await this.said(text);
    return this.until("the message's turn", () => this.sent(entry.id));
  }

  /** A message's record once it went, with the turn it went as or into. */
  private sent(id: string, entries = this.entries) {
    const entry = entries.get(id);
    return entry?.kind === "user" && "turn" in entry.delivery
      ? { ...entry, turn: entry.delivery.turn }
      : undefined;
  }

  /** The tool calls of the turn `turn`. */
  private toolsIn(turn: string, entries = this.entries) {
    return this.listed("tool", entries).filter((one) => one.turn === turn);
  }

  /** The turn `turn`'s end, once it has ended. */
  private ended(turn: string, entries = this.entries) {
    return this.listed("turn", entries).find((one) => one.id === turn);
  }

  private async ask(message: QuarkRequest, beforeAnswer = () => {}) {
    const id = randomUUID();
    let answer: QuarkReply | undefined;
    this.asked.set(id, (reply) => {
      beforeAnswer();
      answer = reply;
    });
    try {
      this.send({ ...message, id });
      const reply = await this.until("the quark request's answer", () => answer);
      if (!reply.ok) throw new Error(`${reply.problem.code}: ${reply.problem.message}`);
      return reply.value;
    } finally {
      this.asked.delete(id);
    }
  }

  private quarkRequest(
    owner: QuarkAgentOwner,
    request: QuarkAgentRequest,
    beforeAnswer?: () => void,
  ) {
    return this.ask({ type: "quark-agent", owner, request }, beforeAnswer);
  }

  private async quarkSay(
    text: string,
    check: (name: string, ok: boolean, detail?: string) => void,
  ) {
    const quark = this.quark;
    if (!quark) throw new Error("No quark agent is open");
    const id = randomUUID();
    let newsBeforeAnswer = false;
    await this.quarkRequest(
      quark.owner,
      { op: "send", message: { id, text, from: { kind: "person" } } },
      () => {
        const entry = quark.entries.get(id);
        newsBeforeAnswer = entry?.kind === "user" && entry.text === text && quark.settled === false;
      },
    );
    check("quark kept news before send resolves", newsBeforeAnswer);
    // Delivery is answered when the turn ends, not when its message is kept.
    return this.until("the quark message's turn", () => this.sent(id, quark.entries));
  }

  /** MCP Apps through the real engine: Matter's own server's tool draws no
   * app; another server's call names its app and keeps its result, its
   * document reads through the engine, and its own tool answers only for
   * the engine, session and server its document was read with. */
  private async checkApps(
    engine: LiveEngineId,
    check: (name: string, ok: boolean, detail?: string) => void,
  ) {
    const own = await this.say(APP_TEXT);
    await this.until("Matter's app turn", () => this.ended(own.turn));
    const ownCall = this.toolsIn(own.turn).find((one) => one.title.includes("matter_live_app"));
    check(
      "no app on Matter's own server",
      ownCall !== undefined && ownCall.app === undefined,
      JSON.stringify(ownCall?.app ?? ownCall?.title ?? "no call"),
    );
    if (!OUTSIDE_ENGINES.includes(engine)) return;

    const shown = await this.say(OUTSIDE_APP_TEXT);
    await this.until("the app's turn", () => this.ended(shown.turn));
    const call = this.toolsIn(shown.turn).find((one) => one.title.includes("matter_live_app"));
    // The app may be known only after the call: its record says so once it is.
    const app = await this.until("the call's app", () => {
      const now = call && this.entries.get(call.id);
      return now?.kind === "tool" ? now.app : undefined;
    }).catch(() => undefined);
    check(
      "app named on its call",
      app?.server === OUTSIDE_SERVER && app.resource === APP_RESOURCE,
      JSON.stringify(app ?? call?.title ?? "no call"),
    );
    check("app's result kept", app?.result !== undefined, JSON.stringify(app?.result ?? null));
    const appAsk = (request: AppRequest) =>
      this.ask({ type: "conversation", to: { kind: "matter" }, item: { kind: "app", request } });
    const read = (await (call
      ? appAsk({ op: "document", call: call.id })
      : Promise.reject(new Error("no call"))
    ).catch((error: Error) => error)) as AppDocument | Error;
    check(
      "app document read through the engine",
      !(read instanceof Error) && read.resource.text === APP_DOCUMENT && read.app.engine === engine,
      read instanceof Error ? read.message : JSON.stringify(read.app.identity),
    );
    // Its calls, bound to the document's engine, session and server, or to another.
    const tick = async (change: Partial<AppDocument["app"]>) =>
      read instanceof Error
        ? read.message
        : appAsk({
            op: "call",
            document: "live",
            app: { ...read.app, ...change },
            name: "matter_live_app_tick",
            arguments: {},
            unasked: false,
          }).then(
            (answer) => JSON.stringify(answer),
            (error: Error) => error.message,
          );
    const otherServer = await tick(
      read instanceof Error ? {} : { identity: { ...read.app.identity, digest: "0".repeat(64) } },
    );
    check(
      "app tool refused for another server",
      otherServer.startsWith("APP_SERVER_CHANGED"),
      otherServer,
    );
    const otherSession = await tick({ session: "another" });
    check(
      "app tool refused in another session",
      otherSession.startsWith("APP_SESSION_CHANGED"),
      otherSession,
    );
    const ticked = await tick({});
    check("app tool answers for its document", ticked.includes("tick "), ticked.slice(0, 200));
  }

  /** `engine` on this computer, as Install sets it up, unless it is already. */
  private async installed(engine: LiveEngineId) {
    const install = () => this.view?.engines[engine].install;
    if (install()?.state === "installed") return;
    console.log(`${engine}: installing…`);
    this.send({ type: "install", engine });
    const installed = await this.until(
      "the install",
      () => {
        const state = install();
        return state?.state === "installed" || state?.state === "failed" ? state : undefined;
      },
      this.waits.install,
    );
    if (installed.state === "failed")
      throw new Error(`The install failed: ${installed.problem.message}`);
  }

  /** A subagent on the other engine, through the tool Matter gives this one:
   * its call reads as a subagent's, and its work under it is the other engine's. */
  private async checkCrossSubagent(
    engine: LiveEngineId,
    check: (name: string, ok: boolean, detail?: string) => void,
  ) {
    const other: LiveEngineId = engine === "claude" ? "codex" : "claude";
    await this.installed(other);
    const delegated = await this.say(crossSubagentText(other));
    // Its turn ends first; its answer comes later, and a turn of its message's reads it.
    await this.until("the turn that started it", () => this.ended(delegated.turn));
    await this.until("the other engine's subagent to end", () => {
      const started = this.toolsIn(delegated.turn).find(
        (one) => one.subagent?.runs?.engine === other,
      );
      return started && started.subagent?.state !== "running" ? started : undefined;
    }).catch(() => {});
    await this.until("the agent to read its answer", () => {
      const answering = this.listed("agent").some(
        (one) => one.at >= delegated.at && one.engine === engine && !one.parent,
      );
      const told = this.listed("matter").find((one) => one.at >= delegated.at);
      const turn = told && "turn" in told.delivery ? told.delivery.turn : delegated.turn;
      return answering && this.ended(turn) ? true : undefined;
    }).catch(() => {});
    const call = this.toolsIn(delegated.turn).find((one) => one.subagent?.runs?.engine === other);
    const work = [...this.entries.values()].filter(
      (one) => call !== undefined && "parent" in one && one.parent === call.id,
    );
    // The folder it found reaches the caller's answer: Matter's agent works in `workshop`.
    const answer = this.listed("agent")
      .filter((one) => one.at >= delegated.at && one.engine === engine && !one.parent)
      .map((one) => one.text)
      .join("\n");
    check(
      `subagent on ${other}`,
      call?.subagent?.state === "done" &&
        work.length > 0 &&
        work.every((one) => "engine" in one && one.engine === other) &&
        answer.includes("workshop"),
      call?.subagent
        ? `${call.subagent.state} ${call.subagent.runs?.engine ?? ""}, ${work.length} under it; ${answer.slice(0, 80) || "no answer"}`
        : "no subagent",
    );
    if (this.only === "subagents") {
      await this.checkStop(engine, other, check);
      await this.checkStop(engine, undefined, check);
    }
  }

  /** The person's stop of a subagent, on the other engine's tool or the
   * engine's own kind: it reads stopped, and its agent hears so. */
  private async checkStop(
    engine: LiveEngineId,
    other: LiveEngineId | undefined,
    check: (name: string, ok: boolean, detail?: string) => void,
  ) {
    const name = other ? `on ${other}` : `of ${engine}'s own`;
    const asked = await this.say(waitingSubagentText(other));
    const running = await this.until(
      `the subagent ${name} to run its command`,
      () =>
        this.listed("tool").find(
          (one) =>
            one.at >= asked.at &&
            one.subagent?.state === "running" &&
            this.listed("tool").some((step) => step.parent === one.id),
        ),
      180_000,
    ).catch(() => undefined);
    if (!running) {
      const started = this.listed("tool").filter((one) => one.at >= asked.at);
      const said = this.listed("agent").filter((one) => one.at >= asked.at && !one.parent);
      return check(
        `stop a subagent ${name}`,
        false,
        `it never ran its command; steps: ${started.map((one) => `${one.title} [${one.subagent?.state ?? one.status}]${one.parent ? " under a call" : ""}`).join(", ") || "none"}; said: ${said.at(-1)?.text.slice(0, 160) ?? "nothing"}`,
      );
    }
    // The turn that started it is over first: what the agent says after the stop is of the stop.
    await this.until("the asked turn to end", () => this.ended(asked.turn), 120_000);
    const heard = this.listed("matter").length;
    const said = this.listed("agent").length;
    await this.ask({
      type: "conversation",
      to: { kind: "matter" },
      item: { kind: "act", act: { op: "stop-subagent", call: running.id } },
    });
    const stopped = await this.until(
      `the subagent ${name} to stop`,
      () =>
        this.listed("tool").find(
          (one) => one.id === running.id && one.subagent?.state === "stopped",
        ),
      60_000,
    ).catch(() => undefined);
    // Claude's engine tells its agent of its own subagent; Matter tells the rest.
    const told = await this.until(
      "its agent to hear",
      () =>
        this.listed("matter")
          .slice(heard)
          .find((one) => one.text.includes("stopped")) ??
        (!other && engine === "claude"
          ? this.listed("agent")
              .slice(said)
              .find((one) => !one.parent)
          : undefined),
      60_000,
    ).catch(() => undefined);
    check(
      `stop a subagent ${name}`,
      stopped !== undefined && told !== undefined,
      `${stopped ? "stopped" : "still running"}; ${told ? "told" : "not told"}`,
    );
    // Its answer to hearing so ends before the next check speaks.
    if (told?.kind === "matter" && "turn" in told.delivery) {
      const { turn } = told.delivery;
      await this.until("the conversation to settle", () => this.ended(turn), 120_000).catch(
        () => {},
      );
    }
  }

  /** Handshake, the commands it offers, a real prompt, a tool call through
   * MCP that returns `word`, a steer into a running turn, and Stop: each
   * reported as it is checked. */
  async checkEngine(
    engine: LiveEngineId,
    word: string,
    probe: QuarkProbe,
    report: (check: Check) => void,
  ) {
    const check = (name: string, ok: boolean, detail = "") => report({ engine, name, ok, detail });
    const owner: QuarkAgentOwner = {
      installation: randomUUID(),
      key: `live-${engine}`,
      quark: { id: "live-check", title: "Live check" },
    };
    try {
      // Agents work on their own here: nothing in the checks waits on the person.
      await this.ask({ type: "set-access", access: "own" });
      await this.ask({ type: "choose", engine });
      // The conversation, once it is on this engine; its install is the engine's own.
      const session = () => (this.view?.session?.engine === engine ? this.view.session : undefined);
      await this.until("the engine's conversation", session);
      await this.installed(engine);
      this.send({ type: "open" });
      const connection = await this.until("a connection", () => {
        const state = session()?.connection;
        return state && ["ready", "needsSignIn", "failed", "needsChoice"].includes(state.state)
          ? state
          : undefined;
      });
      check(
        "handshake",
        connection.state === "ready",
        connection.state === "failed" ? connection.problem.message : connection.state,
      );
      if (connection.state !== "ready") return;
      // Ask agent to review asks for a read-only subagent in the background, so
      // the person can go on talking: its turn ends with the subagent still at it.
      const review = await this.say(
        reviewRequest({
          quark: { title: "Live check" } as QuarkReview["quark"],
          folder: probe.folder,
          source: {
            url: "https://example.com/live.git",
            commit: "0".repeat(40),
          } as QuarkReview["source"],
        }),
      );
      await this.until("the review's turn", () => this.ended(review.turn));
      const reviewer = this.toolsIn(review.turn).find((one) => one.subagent !== undefined);
      check(
        "review in the background",
        reviewer?.subagent?.state === "running",
        reviewer ? `subagent ${reviewer.subagent?.state}` : "started no subagent",
      );
      const entries = new Map<string, Entry>();
      this.quark = { owner, entries };
      const opened = (await this.quarkRequest(owner, {
        op: "get",
        descriptor: { name: "Probe", engine, folder: probe.folder },
        token: probe.token,
      })) as QuarkAgentSnapshot;
      check("quark opens by key", opened.view.engine === engine && opened.entries.length === 0);
      const commands = await this.until(
        "its commands",
        () => (session()?.commands.length ? session()?.commands : undefined),
        this.waits.commands,
      ).catch(() => []);
      check(
        "commands offered",
        commands.length > 0,
        commands.map((command) => `/${command.name}`).join(" "),
      );

      // Each check reads only the turn its own message started, and what
      // this engine said in it.
      const matterProbe = await this.say(PROBE_TEXT);
      await this.until("the probe's turn", () => this.ended(matterProbe.turn));
      const call = this.toolsIn(matterProbe.turn).find((one) =>
        one.title.includes("matter_live_probe"),
      );
      check("tool call through MCP", call?.status === "completed", call?.status ?? "no call");
      const answer = this.listed("agent")
        .filter((one) => one.turn === matterProbe.turn && one.engine === engine)
        .map((one) => one.text)
        .join("\n");
      check("a real prompt", answer.includes(word), answer.slice(0, 80) || "no answer");

      if (this.only !== "subagents") await this.checkApps(engine, check);
      if (this.only === "apps") return;
      await this.checkCrossSubagent(engine, check);
      if (this.only === "subagents") return;

      const quarkProbe = await this.quarkSay(QUARK_PROBE_TEXT, check);
      await this.until("the quark probe's turn", () => this.ended(quarkProbe.turn, entries));
      const quarkCall = this.toolsIn(quarkProbe.turn, entries).find((one) =>
        one.title.includes("matter_live_probe"),
      );
      check(
        "quark MCP token and folder",
        quarkCall?.status === "completed" && probe.calledFromFolder(),
      );
      const quarkAnswer = this.listed("agent", entries)
        .filter((one) => one.turn === quarkProbe.turn && one.engine === engine)
        .map((one) => one.text)
        .join("\n");
      check("quark real prompt", quarkAnswer.includes(probe.word), quarkAnswer.slice(0, 80));

      const long = await this.say(LONG_TEXT);
      await this.until("the long turn to run a tool", () =>
        this.toolsIn(long.turn).some(
          (one) => one.status === "in_progress" || one.status === "pending",
        )
          ? true
          : undefined,
      );
      const quarkLong = await this.quarkSay(LONG_TEXT, check);
      await this.until("the quark's long tool", () =>
        this.toolsIn(quarkLong.turn, entries).some(
          (one) => one.status === "in_progress" || one.status === "pending",
        )
          ? true
          : undefined,
      );
      await this.ask({ type: "quark-agents-close", installation: owner.installation });
      const interrupted = this.ended(quarkLong.turn, entries);
      check(
        "quark close interrupts with its name",
        interrupted?.outcome === "interrupted" &&
          interrupted.reason === `${owner.quark.title} stopped`,
        interrupted ? `${interrupted.outcome}: ${interrupted.reason}` : "no turn end",
      );
      check(
        "Matter keeps running when the quark closes",
        session()?.running === true &&
          !this.ended(long.turn) &&
          !this.entries.has(quarkLong.id) &&
          !entries.has(long.id),
      );
      this.quark = undefined;
      // Sent while the turn runs, it goes into it.
      const steer = await this.said("When you are done, also say the word STEERED.");
      const steered = await this.until("the steer's answer", () => {
        const one = this.entries.get(steer.id);
        return one?.kind === "user" && one.delivery.state !== "sending" ? one.delivery : undefined;
      }).catch(() => undefined);
      check(
        "steer",
        steered?.state === "accepted" && steered.steered === true && steered.turn === long.turn,
        steered?.state ?? "no answer",
      );
      const stopped = Date.now();
      await this.window({ op: "stop" });
      const ended = await this.until(
        "the stopped turn",
        () => this.ended(long.turn),
        this.waits.stop,
      ).catch(() => undefined);
      check(
        "Stop",
        ended?.outcome === "cancelled",
        `${ended?.outcome ?? "not ended"} in ${((Date.now() - stopped) / 1000).toFixed(1)}s`,
      );

      // Thinking shows as the engine thinks.
      const thinking = await this.say(THINK_TEXT);
      await this.until("the thinking turn", () => this.ended(thinking.turn));
      const thoughts = this.listed("thought").filter((one) => one.turn === thinking.turn);
      check(
        "thinking",
        thoughts.some((one) => one.text.trim() !== ""),
        `${thoughts.length} thoughts`,
      );

      // In plan mode the plan comes as a proposal; Implement leaves plan mode
      // for how the person chose agents work.
      const planned = engineSpec(engine).readOnlyMode;
      await this.ask({
        type: "conversation",
        to: { kind: "matter" },
        item: { kind: "act", act: { op: "set-mode", mode: planned } },
      });
      await this.until("plan mode", () =>
        session()?.mode?.current === planned ? true : undefined,
      );
      const plan = await this.say(PLAN_TEXT);
      const proposal = await this.until("the plan", () =>
        this.listed("proposal").find((one) => one.turn === plan.turn),
      ).catch(() => undefined);
      check("plan card", proposal !== undefined, proposal?.text.slice(0, 80) ?? "no plan");
      if (proposal) {
        await this.ask({
          type: "conversation",
          to: { kind: "matter" },
          item: { kind: "act", act: { op: "implement", proposal: proposal.id } },
        });
        const left = await this.until("plan mode left", () =>
          session()?.mode?.current === engineSpec(engine).modes.own ? true : undefined,
        ).catch(() => false);
        check("Implement leaves plan mode", left === true, session()?.mode?.current ?? "no mode");
        await this.window({ op: "stop" });
        await this.until(
          "the plan's work to stop",
          () => (session()?.running ? undefined : true),
          this.waits.stop,
        ).catch(() => undefined);
      }

      // Compact answers once the compaction is done, and the conversation
      // says so; its record arrives with the next batch of news.
      const before = new Set(this.listed("compaction").map((one) => one.id));
      const asked = await this.ask({
        type: "conversation",
        to: { kind: "matter" },
        item: { kind: "act", act: { op: "compact" } },
      }).then(
        () => undefined,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      const compaction = asked
        ? undefined
        : await this.until("the compaction's record", () =>
            this.listed("compaction").find((one) => !before.has(one.id) && one.state !== "running"),
          ).catch(() => undefined);
      check(
        "Compact",
        compaction?.state === "done",
        asked ?? compaction?.state ?? "no compaction recorded",
      );

      // A subagent's work is its own call's, ending by its own end.
      if (engine === "claude") {
        const delegated = await this.say(SUBAGENT_TEXT);
        await this.until("the subagent turn", () => this.ended(delegated.turn));
        const sub = this.toolsIn(delegated.turn).find((one) => one.subagent !== undefined);
        check("subagent", sub?.subagent?.state === "done", sub?.subagent?.state ?? "no subagent");
      }

      // A quark's agent made read-only works in its engine's read-only mode.
      const reader = {
        owner: { ...owner, key: `live-${engine}-reader` },
        entries: new Map<string, Entry>(),
      };
      this.quark = reader;
      await this.quarkRequest(reader.owner, {
        op: "get",
        descriptor: { name: "Reader", engine, folder: probe.folder, access: "read" },
        token: probe.token,
      });
      const read = await this.quarkSay("Say the word READ and nothing else.", check);
      await this.until("the reader's turn", () => this.ended(read.turn, reader.entries));
      const mode = this.quark?.view?.mode?.current;
      check("read-only quark agent", mode === engineSpec(engine).readOnlyMode, mode ?? "no mode");
      // Matter's own tools still run for it, unasked, one that changes something too.
      const readProbe = await this.quarkSay(PROBE_TEXT, check);
      await this.until("the reader's probe", () => this.ended(readProbe.turn, reader.entries));
      const readCall = this.toolsIn(readProbe.turn, reader.entries).find((one) =>
        one.title.includes("matter_live_probe"),
      );
      check(
        "read-only agent calls Matter's tools",
        readCall?.status === "completed",
        readCall?.status ?? "no call",
      );
      await this.ask({ type: "quark-agents-close", installation: owner.installation });
      this.quark = undefined;
    } catch (error) {
      check("run", false, error instanceof Error ? error.message : String(error));
    } finally {
      if (this.quark) {
        await this.ask({ type: "quark-agents-close", installation: owner.installation }).catch(
          (error) => check("quark cleanup", false, String(error)),
        );
        this.quark = undefined;
      }
    }
  }
}
