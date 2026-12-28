// What main does with each message of the agent process's, in its order,
// one after another (`ProcessStart.heard`): none may wait on more than an
// ending's turn or the host's state while Matter starts.
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { AgentEvent } from "../../agent/bridge.ts";
import type { MatterChange } from "../../agent/conversation-news.ts";
import type {
  ComputerAsk,
  CopiesAsk,
  CopyReply,
  FromAgent,
  ResetLimit,
  ToAgent,
} from "../../agent/protocol.ts";
import type { KeyedListeners, Listeners } from "../../listeners.ts";
import type {
  ConversationAddress,
  HelperConversation,
  OwnConversation,
} from "../../sdk/conversations.ts";
import type { Kept } from "./kept.ts";
import { ownerName } from "./kept.ts";
import type { makeOwned } from "./owned.ts";
import type { AgentProcess } from "./process.ts";
import type { QuarkAgentEvent } from "./reopen.ts";

/** A call of Matter's endpoint an agent asks to make, whose line its
 * approval shows (`describeCall`), and where the line goes. */
export interface DescribeAsked {
  readonly token: string;
  readonly tool: string;
  readonly input?: string;
  readonly answer: (line: string | undefined) => Effect.Effect<void>;
}

/** An ask of another computer the agent process makes through main
 * (`computer-ask`), and where its reply goes. */
export interface ComputerAsked {
  readonly id: string;
  readonly computer: string;
  readonly ask: ComputerAsk;
  readonly answer: (
    reply: Extract<ToAgent, { type: "computer-asked" }>["reply"],
  ) => Effect.Effect<void>;
}

/** The agent gave up on an ask: ended here, then answered so. */
export interface ComputerAskCancelled {
  readonly cancel: string;
  readonly answer: ComputerAsked["answer"];
}

/** An ask of a quark's `Copies` the agent process makes through main
 * (`copy-ask`), and where its reply goes, or one it gave up on. */
export type CopyAsked =
  | {
      readonly id: string;
      readonly installation: string;
      readonly ask: CopiesAsk;
      readonly answer: (reply: CopyReply) => Effect.Effect<void>;
    }
  | { readonly cancel: string };

export interface HeardPort {
  readonly kept: Kept;
  readonly owned: Effect.Success<ReturnType<typeof makeOwned>>;
  readonly skills: Effect.Effect<string[]>;
  /** The devices paired here now; none when unreadable. */
  readonly paired: Effect.Effect<readonly string[] | null>;
  /** A helper's own token for the endpoint (`EndpointAccess.issueHelper`). */
  readonly helperToken: (helper: HelperConversation, from?: string) => Effect.Effect<string>;
  /** The tools of Matter's endpoint that only read. */
  readonly reads: Effect.Effect<{ tools: string[]; asking: string[] }>;
  readonly log: (line: string, detail?: string) => Effect.Effect<void>;
  /** A server an engine runs listens at `port` here, or no longer does. */
  readonly listening: (port: number, open: boolean) => Effect.Effect<void>;
  /** What a call an agent asks to make would do: whoever hears it answers
   * apart from this lane. */
  readonly describes: Listeners<DescribeAsked>;
  /** Asks of another computer: whoever hears one answers it apart from this
   * lane, as a follow waits up to its `waitMs` there. */
  readonly computerAsks: Listeners<ComputerAsked | ComputerAskCancelled>;
  /** Asks of a quark's worktrees: whoever hears one answers it apart from
   * this lane, as a checkout may take long. */
  readonly copyAsks: Listeners<CopyAsked>;
  readonly helpersElsewhere: Listeners<Readonly<Record<string, number>>>;
  readonly events: Listeners<AgentEvent>;
  readonly matterNews: Listeners<MatterChange>;
  readonly ownNews: Listeners<{ conversation: OwnConversation; change: MatterChange }>;
  readonly helperAccessChanged: Listeners<void>;
  readonly quarkNews: Listeners<QuarkAgentEvent>;
  readonly limited: Listeners<{ owner: ConversationAddress; reset: ResetLimit }>;
  /** What another computer follows of the trees it started here changed,
   * under its device's ID. */
  readonly linkedNews: KeyedListeners<void>;
}

const without = <V>(map: ReadonlyMap<string, V>, key: string) =>
  new Map([...map].filter(([each]) => each !== key));

export const makeHeard =
  (port: HeardPort) =>
  (message: FromAgent, from: AgentProcess): Effect.Effect<void> => {
    const { kept } = port;
    switch (message.type) {
      case "view":
        return SubscriptionRef.set(kept.view, message.view).pipe(
          // Matter's agent's helpers' asks wait in the card with the others.
          Effect.andThen(kept.seen),
          Effect.andThen(port.events.tell({ type: "view", view: message.view })),
        );
      case "crashed":
        return port.log(`The agent process crashed: ${message.error}`, message.stack);
      case "matter-change":
        return port.matterNews.tell(message.change);
      case "owned":
        return port.owned.add({
          ...message.identity,
          group: message.group,
          ...(message.owner ? { owner: message.owner } : {}),
        });
      case "released":
        return port.owned.released(message.identities);
      case "listening":
        return port.listening(message.port, message.open);
      case "log":
        return port.log(message.text, message.detail);
      case "linked-changed":
        return port.linkedNews.tell(message.device, undefined);
      case "linked-paired":
        return Effect.flatMap(port.paired, (devices) =>
          from.send({ type: "linked-paired", id: message.id, devices }),
        );
      case "helper-token":
        return Effect.flatMap(port.helperToken(message.helper, message.from), (token) =>
          from.send({ type: "helper-token", id: message.id, token }),
        );
      case "quark-skills":
        return Effect.flatMap(port.skills, (folders) =>
          from.send({ type: "quark-skills", id: message.id, folders }),
        );
      case "tool-reads":
        return Effect.flatMap(port.reads, ({ tools, asking }) =>
          from.send({ type: "tool-reads", id: message.id, tools, asking }),
        );
      case "describe-call":
        return port.describes.tell({
          token: message.token,
          tool: message.tool,
          ...(message.input === undefined ? {} : { input: message.input }),
          answer: (line) =>
            from.send({ type: "describe-call", id: message.id, ...(line ? { line } : {}) }),
        });
      case "computer-ask":
        return port.computerAsks.tell({
          id: message.id,
          computer: message.computer,
          ask: message.ask,
          answer: (reply) => from.send({ type: "computer-asked", id: message.id, reply }),
        });
      case "computer-ask-cancel":
        return port.computerAsks.tell({
          cancel: message.id,
          answer: (reply) => from.send({ type: "computer-asked", id: message.id, reply }),
        });
      case "copy-ask":
        return port.copyAsks.tell({
          id: message.id,
          installation: message.installation,
          ask: message.ask,
          answer: (reply) => from.send({ type: "copy-asked", id: message.id, reply }),
        });
      case "copy-ask-cancel":
        return port.copyAsks.tell({ cancel: message.id });
      case "helpers-elsewhere":
        return port.helpersElsewhere.tell(message.open);
      case "reported":
        return Ref.update(kept.reports, (now) => without(now, message.id));
      case "quark-agent-change": {
        const { owner, view, about } = message.change;
        return Effect.andThen(
          view && about ? kept.quarkView(owner, about, view) : Effect.void,
          port.quarkNews.tell({ type: "change", change: message.change }),
        );
      }
      case "quark-agent-reported":
        return Ref.update(kept.quarkReports, (now) =>
          without(now, `${ownerName(message.owner)}/${message.id}`),
        );
      case "own-change": {
        const { conversation, change } = message;
        return Effect.gen(function* () {
          const moved = change.view ? yield* kept.ownView(conversation, change.view) : false;
          if (moved) yield* port.helperAccessChanged.tell(undefined);
          yield* port.ownNews.tell({ conversation, change });
        });
      }
      case "limited":
        return port.limited.tell({ owner: message.owner, reset: message.reset });
      // The process's own: answered, failed and quitting.
      case "quark-agent-done":
      case "failed":
      case "quit-done":
        return Effect.void;
      default:
        // Every message has a case: one added without one doesn't compile.
        return message satisfies never;
    }
  };
