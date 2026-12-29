import { type ReactNode, useContext, useMemo, useRef } from "react";
import type { ConversationTarget, ParentConversation } from "../../sdk/conversations.ts";
import { AgentConversationView } from "./AgentConversationView.tsx";
import { useAttachments } from "./attaching.ts";
import { ComputerAwayContext } from "./away.ts";
import type { ConversationComposerProps } from "./Composer.tsx";
import { placeKey } from "./draft-place.ts";
import { type ConversationHost, ConversationHostContext, type KeptJournal } from "./host.ts";
import { messageId } from "./message-draft.ts";
import { type Outgoing, useOutbox, waits } from "./outbox.ts";
import { conversationPlace } from "./place.ts";
import { WaitingMessages } from "./WaitingMessages.tsx";

/** How the person reads and sends, which is this device's to say. */
export type KeptPreferences = Pick<
  ConversationHost,
  "send" | "timeFormat" | "toolCalls" | "wrapCode"
>;

const NOOP_HOST: Omit<ConversationHost, "connection" | keyof KeptPreferences> = {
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

const targetOf = ({ owner }: KeptJournal): ConversationTarget =>
  owner.kind === "matter"
    ? owner
    : { kind: "quark", installation: owner.installation, key: owner.key };

/** What is drawn of a conversation whose computer is away: its host reaches
 * nothing there, and reads and sends as this device says. */
function AwayHost({
  computer,
  computerName,
  preferences,
  children,
}: {
  computer: string;
  computerName: string;
  preferences: KeptPreferences;
  children: ReactNode;
}) {
  const parentHost = useContext(ConversationHostContext);
  const host = useMemo<ConversationHost>(
    () => ({
      ...(parentHost ?? NOOP_HOST),
      ...preferences,
      connection: {
        computer,
        name: computerName,
        agent: undefined,
        base: "",
        confirmations: undefined,
      },
    }),
    [parentHost, preferences, computer, computerName],
  );
  return (
    <ComputerAwayContext.Provider value={true}>
      <ConversationHostContext.Provider value={host}>{children}</ConversationHostContext.Provider>
    </ComputerAwayContext.Provider>
  );
}

/** The message box of a conversation whose computer is away, and the
 * messages that wait for it: each goes to the life `owner`, after the last
 * entry this device has of it (`after`). */
function useAwayBox({
  computer,
  computerName,
  target,
  owner,
  label,
  after,
  now,
}: {
  computer: string;
  computerName: string;
  target: ConversationTarget;
  owner: ParentConversation;
  label: string;
  after: string | undefined;
  now: number;
}) {
  const attaching = useAttachments(target);
  const { outbox, held } = useOutbox(target);
  const waiting = useMemo(() => held.outgoing.filter(waits), [held.outgoing]);
  const composer = useMemo<ConversationComposerProps>(
    () => ({
      conversation: placeKey(computer, target),
      draft: held.draft,
      onDraftChange: outbox.setDraft,
      waitsWhileAway: true,
      attachments: attaching.composer,
      gluons: attaching.gluons,
      availability: { kind: "ready" },
      label,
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
          standing: { state: "waiting", ...(after ? { after } : {}) },
          owner,
        };
        outbox.add(outgoing);
        attaching.sent({ ready, staged, gluons });
      },
    }),
    [computer, target, held.draft, outbox, attaching, label, owner, after],
  );
  return {
    attaching,
    held,
    waiting,
    composer,
    messages: (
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
    ),
  };
}

/**
 * Renders a phone's kept conversation copy with the message box and waiting
 * messages backed by the same persisted outbox and staged file store as the
 * live conversation, so messages and files stay visible and queue seamlessly
 * both while away and during the brief kept-to-live hydration window.
 * When `caption` is omitted (computer live and first read on its way), the
 * "Kept …" footer caption is hidden while keeping the composer and waiting
 * outbox mounted.
 */
export function KeptConversationView({
  computer,
  computerName,
  kept,
  caption,
  now,
  preferences,
  onOpenLink,
  onOpenAttachment,
}: {
  computer: string;
  computerName: string;
  kept: KeptJournal;
  caption?: string | undefined;
  now: number;
  preferences: KeptPreferences;
  onOpenLink(url: string): void | Promise<void>;
  onOpenAttachment(): void;
}) {
  const where = useMemo(() => conversationPlace(computer, kept.owner), [computer, kept.owner]);
  const target = useMemo(() => targetOf(kept), [kept]);
  return (
    <AwayHost computer={computer} computerName={computerName} preferences={preferences}>
      <KeptConversationInteractive
        computer={computer}
        computerName={computerName}
        target={target}
        kept={kept}
        where={where}
        caption={caption}
        now={now}
        onOpenLink={onOpenLink}
        onOpenAttachment={onOpenAttachment}
      />
    </AwayHost>
  );
}

function KeptConversationInteractive({
  computer,
  computerName,
  target,
  kept,
  where,
  caption,
  now,
  onOpenLink,
  onOpenAttachment,
}: {
  computer: string;
  computerName: string;
  target: ConversationTarget;
  kept: KeptJournal;
  where: ReturnType<typeof conversationPlace>;
  caption: string | undefined;
  now: number;
  onOpenLink(url: string): void | Promise<void>;
  onOpenAttachment(): void;
}) {
  const { attaching, composer, messages } = useAwayBox({
    computer,
    computerName,
    target,
    owner: kept.owner,
    label: `Message ${kept.name}`,
    after: kept.entries.at(-1)?.id,
    now,
  });
  return (
    <AgentConversationView
      life={kept.owner}
      label={`Conversation with ${kept.name}, as kept on this phone`}
      allowedActions={false}
      transcript={{
        kept: true,
        entries: kept.entries,
        name: kept.name,
        where,
        onOpenLink,
        onOpenAttachment,
      }}
      notices={
        <>
          {caption && (
            <p className="kept-conversation-foot" role="status">
              {caption}
            </p>
          )}
          {messages}
        </>
      }
      composer={composer}
      dropFiles={(files) => attaching.composer.addFiles([...files])}
    />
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
  preferences,
}: {
  computer: string;
  computerName: string;
  empty: ReactNode;
  now: number;
  preferences: KeptPreferences;
}) {
  return (
    <AwayHost computer={computer} computerName={computerName} preferences={preferences}>
      <AwayConversationInner
        key={computer}
        computer={computer}
        computerName={computerName}
        empty={empty}
        now={now}
      />
    </AwayHost>
  );
}

const MATTER_TARGET = { kind: "matter" } as const;

function AwayConversationInner({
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
  const { attaching, held, waiting, composer, messages } = useAwayBox({
    computer,
    computerName,
    target: MATTER_TARGET,
    owner: MATTER_TARGET,
    label: "Message Matter",
    after: undefined,
    now,
  });
  const hasQueued =
    waiting.length > 0 ||
    held.draft.text.trim().length > 0 ||
    held.draft.chips.length > 0 ||
    attaching.gluons.items.length > 0 ||
    attaching.staged().length > 0 ||
    attaching.ready().length > 0;
  // Once the box is open for queued work, keep it mounted even after the last
  // waiting item is removed or edited so the window does not jump away.
  const latchedRef = useRef(false);
  if (hasQueued) latchedRef.current = true;
  if (!latchedRef.current) return <>{empty}</>;
  return (
    <div className="conversation-window away-conversation">
      <AgentConversationView
        life={MATTER_TARGET}
        label={`Conversation on ${computerName}`}
        allowedActions={false}
        transcript={{
          kept: true,
          entries: [],
          name: "Matter",
          empty,
          onOpenLink: () => {},
          onOpenAttachment: () => {},
        }}
        notices={messages}
        composer={composer}
        dropFiles={(files) => attaching.composer.addFiles([...files])}
      />
    </div>
  );
}
