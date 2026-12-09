import { type ReactNode, useContext, useMemo, useRef } from "react";
import type { ConversationTarget } from "../../sdk/conversations.ts";
import { AgentConversationView } from "./AgentConversationView.tsx";
import { useAttachments } from "./attaching.ts";
import { ComputerAwayContext } from "./away.ts";
import type { ConversationComposerProps } from "./Composer.tsx";
import { placeKey } from "./draft-place.ts";
import { type ConversationHost, ConversationHostContext, type KeptJournal } from "./host.ts";
import { messageId } from "./message-draft.ts";
import { type Outgoing, useOutbox } from "./outbox.ts";
import { conversationPlace } from "./place.ts";
import { ConversationTranscript, type ConversationTranscriptProps } from "./Transcript.tsx";
import { WaitingMessages } from "./WaitingMessages.tsx";

const NOOP_HOST: Omit<ConversationHost, "connection"> = {
  timeFormat: "12h",
  allowed: false,
  allowedActions: () => null,
  openAllowed: () => {},
  openAgents: () => {},
  engine: () => undefined,
  engines: () => [],
  engineSetup: () => null,
  engineOptions: async () => ({ options: [] }),
  engineReads: { subscribe: () => () => {}, get: () => undefined },
  accessChoice: () => null,
  setupChanges: { subscribe: () => () => {}, get: () => undefined },
};

const MATTER_TARGET = { kind: "matter" } as const;

function targetOf(kept: KeptJournal): ConversationTarget | undefined {
  if (kept.owner.kind === "matter") return { kind: "matter" };
  if (kept.owner.kind === "quark") {
    return { kind: "quark", installation: kept.owner.installation, key: kept.owner.key };
  }
  return undefined;
}

function useAwayHost(computer: string, computerName: string): ConversationHost {
  const parentHost = useContext(ConversationHostContext);
  return useMemo<ConversationHost>(
    () => ({
      ...(parentHost ?? NOOP_HOST),
      connection: {
        computer,
        name: computerName,
        agent: undefined,
        base: "",
        confirmations: undefined,
      },
    }),
    [parentHost, computer, computerName],
  );
}

/** Shared outbox + staged attachments + composer state for offline kept and cold-away views. */
function useOfflineConversation({
  computer,
  target,
  owner,
  composerLabel,
  lastSeen,
}: {
  computer: string;
  target: ConversationTarget;
  owner: Outgoing["owner"];
  composerLabel: string;
  lastSeen?: string | undefined;
}) {
  const attaching = useAttachments(target);
  const { outbox, held } = useOutbox(target);
  const waiting = useMemo(
    () =>
      held.outgoing.filter(
        (going) => going.standing.state === "waiting" || going.standing.state === "resending",
      ),
    [held.outgoing],
  );
  const composer = useMemo<ConversationComposerProps>(
    () => ({
      conversation: placeKey(computer, target),
      draft: held.draft,
      onDraftChange: outbox.setDraft,
      waitsWhileAway: true,
      attachments: attaching.composer,
      availability: { kind: "ready" },
      label: composerLabel,
      onSend: async (text, context, gluons) => {
        const ready = attaching.ready();
        const staged = attaching.staged();
        const outgoing: Outgoing = {
          message: {
            id: messageId(),
            text,
            ...(ready.length ? { attachments: ready.map((item) => item.attachment) } : {}),
            ...(context.length ? { context: [...context] } : {}),
            ...(gluons.length ? { gluons: [...gluons] } : {}),
          },
          ...(staged.length ? { stagedAttachments: staged.map((item) => item.staged) } : {}),
          at: Date.now(),
          standing: { state: "waiting", ...(lastSeen ? { after: lastSeen } : {}) },
          owner,
        };
        outbox.add(outgoing);
        attaching.sent({ ready, staged, gluons });
      },
    }),
    [computer, target, held.draft, outbox, attaching, composerLabel, owner, lastSeen],
  );
  return { attaching, outbox, held, waiting, composer };
}

function OfflineConversationView({
  computer,
  computerName,
  target,
  owner,
  label,
  composerLabel,
  lastSeen,
  transcript,
  beforeWaiting,
  now,
  latchEmpty,
  wrapperClassName,
}: {
  computer: string;
  computerName: string;
  target: ConversationTarget;
  owner: Outgoing["owner"];
  label: string;
  composerLabel: string;
  lastSeen?: string | undefined;
  transcript: ConversationTranscriptProps;
  beforeWaiting?: ReactNode;
  now: number;
  /** When set, renders this node alone until a waiting message, draft, or attachment exists. */
  latchEmpty?: ReactNode;
  wrapperClassName?: string;
}) {
  const { attaching, outbox, held, waiting, composer } = useOfflineConversation({
    computer,
    target,
    owner,
    composerLabel,
    lastSeen,
  });
  const hasQueued =
    latchEmpty !== undefined &&
    (waiting.length > 0 ||
      held.draft.text.trim().length > 0 ||
      held.draft.chips.length > 0 ||
      attaching.staged().length > 0 ||
      attaching.ready().length > 0);
  // Once the box is open for queued work, keep it mounted even after the last
  // waiting item is removed or edited so the window does not jump away.
  const latchedRef = useRef(false);
  if (hasQueued) latchedRef.current = true;
  if (latchEmpty !== undefined && !latchedRef.current) return <>{latchEmpty}</>;

  const view = (
    <AgentConversationView
      life={owner}
      label={label}
      allowedActions={false}
      transcript={transcript}
      notices={
        <>
          {beforeWaiting}
          <WaitingMessages
            waiting={waiting}
            name={computerName}
            waitsFor={() => "computer"}
            unkept={held.unkept}
            now={now}
            send={() => {}}
            edit={(going) => outbox.editBack(going.message.id, attaching.giveBack)}
            remove={(going) => outbox.remove(going.message.id)}
          />
        </>
      }
      composer={composer}
      dropFiles={(files) => attaching.composer.addFiles([...files])}
    />
  );
  return wrapperClassName ? <div className={wrapperClassName}>{view}</div> : view;
}

/**
 * Renders a phone's kept conversation copy. When `caption` is omitted (brief
 * transition while the computer is live and its first read is on its way),
 * renders the transcript alone. When `caption` is provided (computer away or
 * connecting on a cold start), shows the message box and waiting messages
 * backed by the same persisted outbox and staged file store as the live
 * conversation, so messages and files wait and go once the computer is back.
 */
export function KeptConversationView({
  computer,
  computerName,
  kept,
  caption,
  now,
  onOpenLink,
  onOpenAttachment,
}: {
  computer: string;
  computerName: string;
  kept: KeptJournal;
  caption?: string | undefined;
  now: number;
  onOpenLink(url: string): void | Promise<void>;
  onOpenAttachment(): void;
}) {
  const host = useAwayHost(computer, computerName);
  const where = useMemo(() => conversationPlace(computer, kept.owner), [computer, kept.owner]);
  const target = useMemo(() => targetOf(kept), [kept]);

  if (!caption || !target) {
    return (
      <section
        className="matter-conversation conversation"
        aria-label={`Conversation with ${kept.name}, as kept on this phone`}
      >
        <ConversationTranscript
          kept
          entries={kept.entries}
          name={kept.name}
          where={where}
          onOpenLink={onOpenLink}
          onOpenAttachment={onOpenAttachment}
        />
      </section>
    );
  }

  return (
    <ComputerAwayContext.Provider value={true}>
      <ConversationHostContext.Provider value={host}>
        <OfflineConversationView
          computer={computer}
          computerName={computerName}
          target={target}
          owner={kept.owner}
          label={`Conversation with ${kept.name}, as kept on this phone`}
          composerLabel={`Message ${kept.name}`}
          lastSeen={kept.entries.at(-1)?.id}
          transcript={{
            kept: true,
            entries: kept.entries,
            name: kept.name,
            where,
            onOpenLink,
            onOpenAttachment,
          }}
          beforeWaiting={
            <p className="kept-conversation-foot" role="status">
              {caption}
            </p>
          }
          now={now}
        />
      </ConversationHostContext.Provider>
    </ComputerAwayContext.Provider>
  );
}

/**
 * Cold-away conversation window on a device with no kept transcript store
 * (desktop): renders `empty` (the centered away card) alone when nothing waits
 * in the outbox or draft; once anything waits or has been drafted for this
 * computer (such as after a reload while away), shows the existing persisted
 * outbox (`WaitingMessages`), staged files, and message box alongside `empty`
 * so waiting messages stay visible, editable, and removable.
 */
export function AwayConversationView({
  computer,
  computerName,
  empty,
  now,
}: {
  computer: string;
  computerName: string;
  empty: ReactNode;
  now: number;
}) {
  const host = useAwayHost(computer, computerName);
  return (
    <ComputerAwayContext.Provider value={true}>
      <ConversationHostContext.Provider value={host}>
        <OfflineConversationView
          computer={computer}
          computerName={computerName}
          target={MATTER_TARGET}
          owner={MATTER_TARGET}
          label={`Conversation on ${computerName}`}
          composerLabel="Message Matter"
          transcript={{
            kept: true,
            entries: [],
            name: "Matter",
            empty,
            onOpenLink: () => {},
            onOpenAttachment: () => {},
          }}
          now={now}
          latchEmpty={empty}
          wrapperClassName="conversation-window away-conversation"
        />
      </ConversationHostContext.Provider>
    </ComputerAwayContext.Provider>
  );
}
