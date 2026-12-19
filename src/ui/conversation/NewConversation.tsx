import * as Schema from "effect/Schema";
import {
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { picked as choicesPicked, offers } from "../../sdk/agent-choices.ts";
import {
  type AgentEngineOptions,
  type AgentState,
  DEFAULT_CHOICE,
  MODEL_OPTION,
} from "../../sdk/agent-state.ts";
import {
  AGENT_ENGINES,
  type AgentEngine,
  agentEngineName,
  type PersonMessage,
  personMessageSchema,
} from "../../sdk/agents.ts";
import { type Problem, problemLine, problemOf } from "../../sdk/errors.ts";
import { useHand } from "../hand.ts";
import { Button } from "../primitives.tsx";
import { QuarkScopeContext } from "../scope.tsx";
import { WaitingWords } from "../waiting.tsx";
import { AgentPicker, type AgentPickerHandle } from "./AgentPicker.tsx";
import { useAttachments } from "./attaching.ts";
import { ConversationComposer } from "./Composer.tsx";
import { type DraftPlace, placeKey } from "./draft-place.ts";
import { ConversationHostContext, useConversationComputer } from "./host.ts";
import { EMPTY_DRAFT, messageId } from "./message-draft.ts";
import { NOT_READIED, UNTIL_STARTED } from "./options-codes.ts";
import { useOutbox } from "./outbox.ts";
import { COMPUTER_AWAY } from "./unknown-outcome.ts";

/** What the person sent from a `NewConversation`: their message, and the
 * engine and choices they picked for the agent that will take it. */
export interface NewConversationSent {
  message: PersonMessage;
  engine: AgentEngine;
  /** The choices they changed, by option ID (`MODEL_OPTION` among them);
   * each one left out is the engine's own. */
  choices: Readonly<Record<string, string>>;
  /** Whether the command key (⌘ on a Mac, Ctrl elsewhere) was held as the
   * person sent it, with Enter or Send: with Enter set to send, it tells
   * "send and open" from "send". False from the handle's `send()`. */
  command: boolean;
}

/** What a quark's window holds of its `NewConversation`, by its `ref`. */
export interface NewConversationHandle {
  /** Sends what is in the box, as Send does: once, and nothing from an empty
   * box or while a send is under way. For a quark's own registered command. */
  send(): void;
}

export type NewConversationProps = {
  /** Its handle, for a quark's command that sends what is in the box. */
  ref?: Ref<NewConversationHandle>;
  /** The name this box's draft is kept under in the quark, through a restart:
   * one for each place the quark starts conversations from. */
  draft: string;
  /** The engine it opens on. Without it, follows Matter's own agent's current
   * engine until the person picks in this box. Their pick wins over both.
   * With none chosen in Matter, leads to choosing one. */
  engine?: AgentEngine;
  /** The choices it opens with when the person has no last choice for that
   * engine, as `onSend` hands them back (a model, an effort). One that engine
   * no longer offers is dropped, its default standing; the person's own picks win from then on. */
  choices?: Readonly<Record<string, string>>;
  /** The box's name for a screen reader. */
  label?: string;
  placeholder?: string;
  /** The quark's own controls in the box's row, after the picker: where the
   * conversation will work, say. */
  controls?: ReactNode;
  /** Hands the message to the quark, which makes the agent and sends it as
   * the person's (`QuarkAgent.send`). Resolved, the draft clears; rejected,
   * it stays as it was and the box says why. */
  onSend(sent: NewConversationSent): Promise<void>;
};

const noChanges = () => () => {};
const NONE: Readonly<Record<string, string>> = {};

/**
 * Matter's message box for a conversation that doesn't exist yet: the same
 * box, attachments, gluons and dictation as every conversation's, and its
 * picker bound to the person's pick instead of an agent. It reads the engines
 * the person has and their choices from Matter. The draft is kept under the
 * quark's `draft`; the pick lasts while the box is drawn. Draws inside a
 * quark's window.
 */
export function NewConversation({
  ref,
  draft,
  engine: first,
  choices: startWith,
  label = "New conversation",
  placeholder,
  controls,
  onSend,
}: NewConversationProps) {
  const scope = useContext(QuarkScopeContext);
  if (!scope) throw new Error("NewConversation draws inside a quark's window.");
  const host = useContext(ConversationHostContext);
  const hand = useHand();
  const computer = useConversationComputer();
  const place = useMemo(
    (): DraftPlace => ({ kind: "new", installation: scope.installation, draft }),
    [scope.installation, draft],
  );
  const attaching = useAttachments(place);
  const { outbox, held } = useOutbox(place);
  const engines = useSyncExternalStore(host?.setupChanges.subscribe ?? noChanges, () =>
    host?.engines(),
  );
  const [picked, setPicked] = useState<{ engine: AgentEngine; choices: Record<string, string> }>();
  // Hear Matter's engine and setup changes, as when the person switches
  // Matter's agent or downloads an engine meanwhile.
  useSyncExternalStore(host?.setupChanges.subscribe ?? noChanges, () => host?.setupChanges.get());
  const engine = picked?.engine ?? first ?? (host ? host.engine() : AGENT_ENGINES[0]);
  const picker = useRef<AgentPickerHandle>(null);
  const engineName =
    engine && (engines?.find((each) => each.id === engine)?.name ?? agentEngineName(engine));
  const setup = !engine ? (
    <section className="conversation-setup-line" aria-label="Choose an agent">
      <div className="conversation-setup-row">
        <span className="conversation-setup-words">
          No agent is chosen for this conversation yet.
        </span>
        <Button size="sm" onClick={() => picker.current?.open()}>
          Choose an agent
        </Button>
      </div>
    </section>
  ) : host ? (
    host.engineSetup(engine, "stopped")
  ) : null;
  const settingUp = setup !== null;
  // Each Try again reads once more.
  const [attempt, setAttempt] = useState(0);
  // The box open on an engine is the person's use of it, chosen or followed:
  // its read readies what it needs first, so its choices show before the
  // first message, which a download meanwhile holds (`readying`).
  const read = useEngineOptions(engine, settingUp, attempt);
  const failed = read.state === "loading" ? undefined : read.problem;
  // Its computer away, the window's own line says so: this box says nothing
  // of that one failure, and nothing was sent. Any other is its own to say.
  const readProblem = failed?.code === COMPUTER_AWAY ? undefined : failed;
  // What the box says of what its engine needs before its first use (its
  // send readies it, it downloads, its download failed, with Try again)
  // comes from its readiness alone, as every surface's does: its reads give
  // the catalogue, and a read that failed for that cause says nothing of it.
  // A setup step says its own.
  const readiness = engine && !setup ? host?.engineReadiness?.(engine, "stopped") : undefined;
  const waiting = readiness?.kind === "waiting" ? readiness.why : undefined;
  // Getting ready, it takes the Send: the conversation it makes waits for it.
  const gettingReady = readiness?.kind === "readying" ? readiness : undefined;
  const readyFailed = readiness?.kind === "failed" ? readiness : undefined;
  const noted = readiness?.kind === "note" ? readiness.placeholder : undefined;
  // What it needs first, readied or not, holds no remembered model.
  const readying = readProblem?.code === UNTIL_STARTED || readProblem?.code === NOT_READIED;
  const catalogueProblem = readying ? undefined : readProblem;
  const remembered = engine ? host?.agentChoices?.get(engine) : undefined;
  const chosen = picked?.choices ?? remembered;
  const initial = chosen ?? startWith;
  const choices =
    chosen ?? (initial && read.state === "ready" ? offeredOf(initial, read.options) : NONE);
  const missing =
    chosen &&
    read.state === "ready" &&
    Object.entries(chosen).some(
      ([id, value]) =>
        !read.options.options.some((option) => option.id === id && offers(option.values, value)),
    );
  // The box sends once for each time this counts up, as its Send would.
  const [submit, setSubmit] = useState(0);
  useImperativeHandle(ref, () => ({ send: () => setSubmit((count) => count + 1) }), []);
  // Each choice reads the person's pick, or what the first turn runs on without one.
  const options = useMemo(
    (): AgentState["options"] =>
      read.state === "ready"
        ? read.options.options.map((option) => ({
            ...option,
            value: choices[option.id] ?? DEFAULT_CHOICE,
          }))
        : [],
    [read, choices],
  );
  return (
    <div className="matter-conversation conversation-new">
      {setup}
      {gettingReady && (
        <section className="conversation-setup-line" aria-label="Getting ready">
          <div className="conversation-setup-row" data-first-use="">
            <span className="conversation-setup-words" role="status">
              <WaitingWords>{gettingReady.why}</WaitingWords>
            </span>
            {gettingReady.detail && (
              <span className="conversation-setup-detail">{gettingReady.detail}</span>
            )}
          </div>
        </section>
      )}
      {waiting && (
        <section className="conversation-setup-line" aria-label="This agent's choices">
          <span className="conversation-setup-words" role="status">{`${waiting}…`}</span>
        </section>
      )}
      {readyFailed ? (
        <div className="matter-conversation conversation-problem" role="alert">
          <span>{problemLine(readyFailed.problem)}</span>
          {readyFailed.tryAgain && (
            <Button size="sm" onClick={readyFailed.tryAgain}>
              Try again
            </Button>
          )}
        </div>
      ) : (
        noted && (
          <section className="conversation-setup-line" aria-label="This agent's choices">
            <span className="conversation-setup-words">{noted}</span>
          </section>
        )
      )}
      {catalogueProblem &&
        !(settingUp && catalogueProblem.code === "ENGINE_OPTIONS_NEED_SETUP") && (
          <div className="matter-conversation conversation-problem" role="alert">
            <span>{problemLine(catalogueProblem)}</span>
            {catalogueProblem.code !== "ENGINE_OPTIONS_NEED_SETUP" && (
              <Button size="sm" onClick={() => setAttempt((count) => count + 1)}>
                Try again
              </Button>
            )}
          </div>
        )}
      {missing && (
        <div className="conversation-problem" role="alert">
          This agent doesn't offer your chosen model or effort. Choose another below.
        </div>
      )}
      <ConversationComposer
        conversation={placeKey(computer, place)}
        draft={held.draft}
        onDraftChange={outbox.setDraft}
        // Remembered choices are the person's: nothing goes until the engine's
        // read says which it offers. A failed read holds a remembered choice.
        availability={
          missing || (chosen && Object.keys(chosen).length > 0 && readProblem && !readying)
            ? { kind: "blocked", placeholder: "Choose another model below" }
            : waiting
              ? { kind: "waiting", why: waiting }
              : !engine
                ? { kind: "waiting", why: "Choose an agent for it first" }
                : host && initial && read.state === "loading" && !gettingReady
                  ? { kind: "waiting", why: `Reading ${engineName}'s choices` }
                  : { kind: "ready" }
        }
        label={label}
        {...(placeholder ? { placeholder } : {})}
        attachments={attaching.composer}
        gluons={attaching.gluons}
        submit={submit}
        onChooseAgent={() => picker.current?.open()}
        bar={{
          start: (
            <>
              <AgentPicker
                ref={picker}
                key={engine}
                {...(engines ? { engines } : {})}
                engine={{ value: engine }}
                options={options}
                optionsProblem={
                  read.state === "failed" && readProblem ? problemLine(readProblem) : undefined
                }
                optionsUntilUsed={readProblem?.code === UNTIL_STARTED}
                onEngine={async (next, model) =>
                  setPicked({
                    engine: next,
                    choices: model
                      ? { [MODEL_OPTION]: model }
                      : { ...host?.agentChoices?.get(next) },
                  })
                }
                onOption={async (id, value) =>
                  engine && setPicked({ engine, choices: choicesPicked(choices, id, value) })
                }
              />
              {controls}
            </>
          ),
        }}
        onSend={async (text, context, gluons, { command, finger }) => {
          if (!engine) return;
          const ready = attaching.ready();
          // As a quark's method takes it, so what the quark stores is what it sends.
          const message = Schema.decodeUnknownSync(personMessageSchema)({
            id: messageId(),
            text,
            ...(ready.length ? { attachments: ready.map((item) => item.attachment) } : {}),
            ...(context.length ? { context: [...context] } : {}),
            ...(gluons.length ? { gluons: [...gluons] } : {}),
          });
          // On its way until the quark took it: nothing moves the box meanwhile (`RunOn`).
          await outbox.starting(() => onSend({ message, engine, choices, command }));
          // Taken by the quark: a finger's press answers in the hand.
          if (finger) hand.touched("done");
          attaching.sent({ ready, gluons });
          // What the person typed while it went stays.
          if (outbox.held.draft.text === text) outbox.setDraft(EMPTY_DRAFT);
        }}
      />
    </div>
  );
}

type Read =
  | { state: "loading" }
  /** With `problem`, a read that failed since: the choices kept are the last known. */
  | { state: "ready"; options: AgentEngineOptions; problem?: Problem }
  | { state: "failed"; problem: Problem };

/** `engine`'s choices as Matter reads them for the box, as chosen, read
 * again when it changes, when whether it needs setting up does
 * (`settingUp`), or on Try again (`attempt`). The engine alone outside
 * Matter's page, where nothing reads them. */
function useEngineOptions(
  engine: AgentEngine | undefined,
  settingUp: boolean,
  attempt: number,
): Read {
  const host = useContext(ConversationHostContext);
  const [read, setRead] = useState<{ engine: AgentEngine; read: Read }>();
  useEffect(() => {
    if (!host || !engine) return;
    let live = true;
    // A failed read is read again (Try again): it shows as reading meanwhile.
    setRead((now) => (now?.engine === engine && now.read.state === "failed" ? undefined : now));
    host.engineOptions(engine, { chosen: true }).then(
      (options) => live && setRead({ engine, read: { state: "ready", options } }),
      (error: unknown) => {
        if (!live) return;
        // A failed read keeps the choices this page read last (the host's
        // reads), the box's model among them, and says why beside them.
        const kept = host.engineReads.get(engine);
        setRead({
          engine,
          read: kept?.state === "ready" ? kept : { state: "failed", problem: problemOf(error) },
        });
      },
    );
    return () => {
      live = false;
    };
  }, [host, engine, settingUp, attempt]);
  // What this page read last of the engine, wherever it was read.
  const subscribe = useCallback(
    (listener: () => void) =>
      host && engine ? host.engineReads.subscribe(engine, listener) : () => {},
    [host, engine],
  );
  const kept = useSyncExternalStore(subscribe, () =>
    host && engine ? host.engineReads.get(engine) : undefined,
  );
  // One read for another engine is no read of this one.
  const own: Read = read && read.engine === engine ? read.read : { state: "loading" };
  // Read whole since, in another window or once what it needed was readied:
  // those choices stand, where this box's own read failed.
  return own.state === "failed" && kept?.state === "ready" && kept.problem === undefined
    ? kept
    : own;
}

/** The `choices` its engine's catalogue offers: each other is dropped. */
const offeredOf = (
  choices: Readonly<Record<string, string>>,
  catalogue: AgentEngineOptions,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(choices).filter(([id, value]) =>
      catalogue.options.some(
        (option) => option.id === id && option.values.some((entry) => entry.value === value),
      ),
    ),
  );
