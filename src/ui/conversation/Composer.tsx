// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/ChatComposer.tsx

import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import type { Command } from "../../sdk/agent-commands.ts";
import type { AgentControlResult, FolderFound } from "../../sdk/agent-controls.ts";
import type { AgentEntry } from "../../sdk/agent-entries.ts";
import { AGENT_MESSAGE_MAX, charactersOver } from "../../sdk/agents.ts";
import type { AgentAttachment } from "../../sdk/attachments.ts";
import type { ContextItem, Quote } from "../../sdk/context-items.ts";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import { type Problem, problemLine } from "../../sdk/errors.ts";
import { GLUON_LIMITS, type GluonRef, gluonKey } from "../../sdk/gluons.ts";
import { GluonPicker } from "../gluons/GluonPicker.tsx";
import { byFinger } from "../hand.ts";
import { Icon } from "../icons.tsx";
import { Button } from "../primitives.tsx";
import { Risen } from "../sheet.tsx";
import { Tooltip } from "../Tooltip.tsx";
import { useComputerAway } from "./away.ts";
import { ComposerActions } from "./ComposerActions.tsx";
import { ComposerField } from "./ComposerField.tsx";
import { AddMenu, OfferMenu } from "./ComposerMenus.tsx";
import { enterSends, NO_KEYS } from "./composing.ts";
import { ConversationHostContext } from "./host.ts";
import type { MessageDraft } from "./message-draft.ts";
import { FeedbackLine, FeedbackLineView, useFeedbackLine } from "./Switches.tsx";
import { useComposerAttachments } from "./use-composer-attachments.ts";
import { useComposerDictation } from "./use-composer-dictation.ts";
import { useComposerFocus } from "./use-composer-focus.ts";
import { useComposerHistory } from "./use-composer-history.ts";
import { useComposerOffers } from "./use-composer-offers.ts";
import { useComposerSend } from "./use-composer-send.ts";
import { useFinger } from "./use-finger.ts";
import { type Rest, useResting } from "./use-resting.ts";

/** The box's own words, with each sign it completes here: `@` where it has a
 * folder, `$` where its agent has skills, `/` where there are commands; under
 * a finger, its first words alone. */
function ownWords(
  { find, commands = [], ownCommands = [] }: ConversationComposerProps,
  finger: boolean,
) {
  if (finger) return "Ask for anything";
  const signs = [
    find && "@ files",
    commands.some((command) => command.skill) && "$ skills",
    (commands.length > 0 || ownCommands.length > 0) && "/ commands",
  ].filter(Boolean);
  return signs.length ? `Ask for anything. ${signs.join(", ")}` : "Ask for anything";
}

/** One of Matter's own commands, offered first after `/`: it runs as it is
 * picked, and its word leaves the box. */
export type OwnCommand = Command & { run(): Promise<AgentControlResult> };

/** What `@` finds under the conversation's folder for what is typed. */
type FolderFinding = FolderFound | { ok: false; problem: Problem };

export type ConversationComposerProps = {
  conversation: string;
  /** The conversation as main knows it, once open: a path chip opens a file
   * under its agent's folder, which main says. */
  owner?: ConversationAddress;
  /** What the person is writing, its words and its chips in the order
   * added: kept by the box's owner, so it stays while the box comes and goes. */
  draft: MessageDraft;
  onDraftChange(draft: MessageDraft): void;
  /** Sends the draft with the passages it quotes and the paths it names,
   * and its gluons, each in its chips' order, and the files its owner holds;
   * resolves once the message is taken. `how.command` says whether the
   * command key was held as it was sent (Enter or Send); `how.finger`,
   * whether a finger's press sent it, which its owner answers in the hand
   * once the message went. */
  onSend(
    text: string,
    context: readonly ContextItem[],
    gluons: readonly GluonRef[],
    how: { command: boolean; finger: boolean },
  ): Promise<void>;
  /** Stops the running turn; none where no turn runs, as before a
   * conversation exists (`NewConversation`). */
  onStop?(): Promise<void>;
  /** While the person's messages wait in the running turn, Stop reads Send
   * now and this runs instead: the turn stops and they start the next one. */
  onSendNow?(): Promise<void>;
  /** When it isn't ready, why, in the box, where typing would happen; with
   * no reason, the box keeps its own prompt, quiet. `why`, while it waits
   * on nothing the person can do, says on Send why it is off. */
  availability:
    | { kind: "ready" }
    | { kind: "waiting" | "blocked"; placeholder?: string; why?: string };
  /** Send while its computer is away makes a message that waits for it
   * (a conversation's box): the box doesn't hold Send then. Without it, a
   * box whose computer is away holds Send (a conversation not started yet). */
  waitsWhileAway?: boolean;
  running?: boolean;
  /** Stop was pressed and the turn hasn't ended yet, as the runtime says
   * (`AgentState.stopping`). */
  stopping?: boolean;
  entries?: readonly AgentEntry[];
  /** The engine's commands, its skills among them. */
  commands?: Command[];
  /** Matter's own commands, offered before the engine's. */
  ownCommands?: readonly OwnCommand[];
  /** The files and folders that best fit what is typed after `@`, found by
   * main as it changes; without it there is no folder, and `@` offers nothing. */
  find?(query: string): Promise<FolderFinding>;
  /** The controls the box's row carries beside its own: at its start, after
   * +, and at its end, before the mic and Send. */
  bar?: { start?: ReactNode; end?: ReactNode };
  /** Opens this message box’s agent picker after a missing-agent refusal. */
  onChooseAgent?(): void;
  /** Opens a new schedule for the conversation: the + menu offers it. */
  onSchedule?(): void;
  label?: string;
  placeholder?: string;
  focus?: number;
  /** Worded label for Send when the next send performs an extra step first
   * (such as "Compact and send"). */
  sendLabel?: string | undefined;
  /** Active wait label shown with stepping dots on the Send pill while an extra
   * step (such as compacting before sending) is in progress. */
  sendWorking?: string | undefined;
  /** Each change sends the draft as Send would, with its checks. */
  submit?: number;
  attachments?: {
    items: readonly ConversationAttachment[];
    addFiles(files: readonly File[]): void;
    remove(key: string): void;
  };
  /** The gluons going with the next message, which the box's owner keeps:
   * added from the + menu's picker or dropped on the box, each a chip in the
   * row, which peeks its owner's box when pressed. */
  gluons?: { items: readonly GluonRef[]; change(items: GluonRef[]): void };
  /** The journal's own alert is shown by the host; a refused send stays here. */
  journalProblem?: boolean;
  /** On a compact page, a conversation's box rests as one line until opened;
   * without it, the box is always whole. */
  rest?: Rest | undefined;
  ref?: Ref<ComposerHandle>;
};
/** What the conversation around the box puts in it. */
export type ComposerHandle = {
  /** A passage from an answer, as a chip after the others; past
   * QUOTES_PER_MESSAGE, none. */
  quote(quote: Quote): void;
  /** The person's keys go to the box. */
  focus(): void;
};
export type ConversationAttachment =
  | { key: string; state: "attaching"; name: string }
  | { key: string; state: "staged"; name: string }
  | { key: string; state: "ready"; attachment: AgentAttachment }
  | { key: string; state: "failed"; name: string; message: string };

/** One box: the message, Stop while a turn runs, Send once there is something to send. */
export function ConversationComposer(props: ConversationComposerProps) {
  // While its computer is away on a box that cannot queue yet, keep what is
  // typed and disable Send silently: the window chrome already says why once.
  const away = useComputerAway() && !props.waitsWhileAway;
  const availability = away ? ({ kind: "waiting" } as const) : props.availability;
  return <Composer key={props.conversation} {...props} availability={availability} />;
}

function Composer(props: ConversationComposerProps) {
  // Under a finger its field is 16 px, where the box's own words keep to their first.
  const finger = useFinger();
  const {
    draft,
    onDraftChange: setDraft,
    onSendNow,
    availability,
    running = false,
    stopping = false,
    entries = [],
    bar,
    label = "Message",
    placeholder: prompt = ownWords(props, finger),
    focus = 0,
    attachments,
    journalProblem,
    owner,
    rest,
  } = props;
  const resting = rest !== undefined && !rest.open;
  const input = useRef<HTMLTextAreaElement>(null);
  const host = useContext(ConversationHostContext);
  const dictationState = useComposerDictation(host, input);
  const { dictation, dictating, mine } = dictationState;
  const chips = useComposerAttachments(props, input, resting);
  const {
    held,
    gluing,
    row,
    files,
    adder,
    setBox,
    adding,
    setAdding,
    addGluon,
    removeGluon,
    over,
    closeAdding,
    attaching,
  } = chips;
  const text = draft.text;
  const tooLong = charactersOver(text);
  // The form holds the words alone: what the box's foot carries (a
  // schedule's form among them) is never part of it, and its Send names it.
  const form = useId();
  const { said, say, forget } = useFeedbackLine();
  const feedbackLine = useMemo(() => ({ say, forget }), [say, forget]);
  const open = availability.kind !== "blocked" && !journalProblem;
  useResting(rest, chips.box, input);
  // Its line starts at the draft's first words, wherever it was left.
  useLayoutEffect(() => {
    if (resting && input.current) Object.assign(input.current, { scrollTop: 0, scrollLeft: 0 });
  }, [resting]);
  // At rest, opening a conversation under a finger raises no keyboard.
  useComposerFocus(input, focus, open, resting && finger);
  const sendingState = useComposerSend(props, { open, row, held, attaching, over }, () =>
    setBrowsing(null),
  );
  const { unsent, setUnsent, sendable, sending, send, stop } = sendingState;
  const write = (next: string) => setDraft({ ...draft, text: next });
  const offers = useComposerOffers(props, open && !resting, row, input, chips.box, setUnsent);
  const { menu, trigger, offered, listing, chosen, pick, showsMenu } = offers;
  const history = useComposerHistory(entries, text, write, offers.place);
  const { setBrowsing } = history;
  const commandHeld = (event: { metaKey: boolean; ctrlKey: boolean }) =>
    host?.send?.command(event) ?? (event.metaKey || event.ctrlKey);
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // An input method's Enter picks its words; nothing goes while it composes.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (offers.onKey(event) || history.onKey(event)) return;
    if (event.key !== "Enter") return;
    const held = {
      shift: event.shiftKey,
      alt: event.altKey,
      command: commandHeld(event.nativeEvent),
    };
    if (!enterSends(held, text, host?.send?.key ?? "enter", finger)) return;
    event.preventDefault();
    void send(held.command);
  };
  // An input that isn't ready says why where typing would happen.
  const reason = availability.kind === "ready" ? undefined : availability.placeholder;
  const placeholder = reason ?? prompt;
  return (
    <>
      {/* While the conversation can't be written, its own alert says so once. */}
      {unsent &&
        !journalProblem &&
        (unsent.code === "AGENT_NO_ENGINE" && props.onChooseAgent ? (
          <div className="conversation-setup-line" role="status">
            <div className="conversation-setup-row">
              <span className="conversation-setup-words">{unsent.message}</span>
              <Button size="sm" onClick={props.onChooseAgent}>
                Choose an agent
              </Button>
            </div>
          </div>
        ) : (
          <div className="conversation-problem" role="alert">
            <span>{problemLine(unsent)}</span>
          </div>
        ))}
      {over && (
        <p className="conversation-gluons-over" role="alert">
          Only {GLUON_LIMITS.carried} gluons go with one message.
        </p>
      )}
      {/* Said as it changes, never cut: the person shortens what they wrote. */}
      <p className="conversation-gluons-over conversation-text-over" aria-live="polite">
        {tooLong > 0 &&
          `${tooLong.toLocaleString()} ${tooLong === 1 ? "character" : "characters"} over the limit of ${AGENT_MESSAGE_MAX.toLocaleString()}`}
      </p>
      <FeedbackLine.Provider value={feedbackLine}>
        <div
          ref={setBox}
          className="matter-conversation conversation-composer"
          data-blocked={availability.kind === "blocked" && reason ? "" : undefined}
          data-rest={resting ? "" : undefined}
          data-opened={rest?.open ? "" : undefined}
        >
          {showsMenu && trigger && (
            <OfferMenu
              id={menu}
              trigger={trigger}
              offers={offered}
              listing={listing}
              active={chosen}
              onPick={pick}
            />
          )}
          {adding === "menu" && (
            <Risen className="matter-conversation" opener={adder} onClose={closeAdding}>
              <AddMenu
                anchor={adder}
                {...(attachments ? { onFiles: () => files.current?.click() } : {})}
                {...(gluing ? { onGluons: () => setAdding("gluons") } : {})}
                {...(props.onSchedule ? { onSchedule: props.onSchedule } : {})}
                onClose={closeAdding}
              />
            </Risen>
          )}
          {adding === "gluons" && (
            <Risen
              className="matter-conversation"
              opener={adder}
              name="Add from a quark"
              onClose={closeAdding}
            >
              <div className="conversation-gluon-picker">
                <GluonPicker
                  held={held}
                  onToggle={(gluon, on) => (on ? addGluon(gluon) : removeGluon(gluonKey(gluon)))}
                  onClose={closeAdding}
                />
              </div>
            </Risen>
          )}
          {attachments && (
            <input
              ref={files}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                attachments.addFiles([...(event.target.files ?? [])]);
                event.target.value = "";
              }}
            />
          )}
          <ComposerField
            form={form}
            input={input}
            open={open}
            text={text}
            chips={chips}
            offers={offers}
            history={history}
            dictationState={dictationState}
            attachments={attachments}
            owner={owner}
            label={label}
            placeholder={placeholder}
            send={send}
            setUnsent={setUnsent}
            write={write}
            onKey={onKey}
            onFocus={() => rest?.setOpen(true)}
            enterKeyHint={
              enterSends(NO_KEYS, text, host?.send?.key ?? "enter", finger) ? "send" : "enter"
            }
          />
          <div className="conversation-composer-bar">
            {open && (attachments || gluing || props.onSchedule) && (
              <Tooltip label="Add to the message">
                <button
                  ref={adder}
                  type="button"
                  className="conversation-attach"
                  aria-haspopup="menu"
                  aria-expanded={adding === "menu"}
                  onClick={() => setAdding(adding === "menu" ? undefined : "menu")}
                >
                  <Icon name="add" />
                </button>
              </Tooltip>
            )}
            {bar?.start}
            <span className="conversation-composer-bar-end">
              {bar?.end}
              <ComposerActions
                dictation={dictation}
                dictating={dictating}
                mine={mine}
                open={open}
                resting={resting}
                input={input}
                running={running}
                stopping={stopping}
                onSendNow={onSendNow}
                stop={stop}
                sendable={sendable}
                sending={sending}
                sendLabel={props.sendLabel}
                sendWorking={props.sendWorking}
                {...(availability.kind === "waiting" && availability.why
                  ? { why: availability.why }
                  : {})}
                form={form}
                onSendClick={(event) => {
                  void send(commandHeld(event), byFinger(event));
                  if (!resting) input.current?.focus();
                }}
              />
            </span>
          </div>
          <div className="conversation-composer-feedback">
            <FeedbackLineView said={said} />
          </div>
        </div>
      </FeedbackLine.Provider>
    </>
  );
}
