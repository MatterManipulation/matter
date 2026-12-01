import { useContext, useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import type { TakenBack } from "../../sdk/agent-controls.ts";
import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENTS_PER_MESSAGE,
  type Attachment,
  type AttachResult,
  type AttachSource,
  publicAttachment,
  tooLarge,
} from "../../sdk/attachments.ts";
import { problemOf } from "../../sdk/errors.ts";
import { type GluonRef, gluonKey } from "../../sdk/gluons.ts";
import { useComputerAway } from "./away.ts";
import type { ConversationAttachment } from "./Composer.tsx";
import type { DraftPlace } from "./draft-place.ts";
import { ConversationHostContext, useConversationComputer } from "./host.ts";
import { keepAttached, keptAttached } from "./kept-drafts.ts";
import { newGluons, notBack } from "./message-draft.ts";
import type { Carry } from "./outbox.ts";
import { perConversation } from "./per-conversation.ts";
import {
  onStagedComputerCleared,
  STAGED_MESSAGE_MAX_BYTES,
  type StagedAttachmentRef,
  stagedAttachmentStore,
  stagedStorageProblem,
  tooLargeForWaitingMessage,
} from "./staged-attachments.ts";
import { COMPUTER_AWAY, COMPUTER_DIDNT_ANSWER } from "./unknown-outcome.ts";

/** What a file's chip says once its computer's connection went with the
 * upload before it answered: whether it kept the file isn't known. */
const UNCONFIRMED = "Its computer never confirmed it got this. Attach it again.";

/** A file on its way into the next message: being copied, waiting on this
 * device while its computer is away, kept on the computer, or refused. */
type Attaching =
  | {
      key: string;
      state: "attaching";
      name: string;
      /** Bytes currently being written to local storage while away. */
      stagingBytes?: number;
      /** A staged file currently being uploaded after its computer came back. */
      promoting?: StagedAttachmentRef;
    }
  | Staged
  | Ready
  | { key: string; state: "failed"; name: string; message: string };
/** An attachment kept in this device's storage until its computer is back. */
type Staged = { key: string; state: "staged"; staged: StagedAttachmentRef };
/** An attachment Matter kept on the computer, ready to go with the next message. */
type Ready = { key: string; state: "ready"; attachment: Attachment };

/** Matter's way to keep a copy, or nothing outside Matter's page. */
type Keep = ((source: AttachSource) => Promise<AttachResult>) | undefined;

/**
 * The attachments one draft holds, outside React, for any of Matter's
 * composers: a chip at once, settled once Matter kept the copy, staged it on
 * this device while its computer is away, or refused it. A message takes at
 * most ATTACHMENTS_PER_MESSAGE: one more is refused at once.
 */
function draftAttachments(
  computer: string,
  keep: () => Keep,
  isAway: () => boolean,
  changed: (items: readonly Attaching[]) => void,
  initialStaged: readonly StagedAttachmentRef[] = [],
) {
  let count = 0;
  let items: Attaching[] = initialStaged.map(
    (staged): Staged => ({ key: `attachment-${++count}`, state: "staged", staged }),
  );
  const set = (next: Attaching[]) => {
    items = next;
    changed(items);
  };
  const stagedBytes = (excludeKey?: string) =>
    items.reduce((sum, item) => {
      if (item.key === excludeKey) return sum;
      if (item.state === "staged") return sum + item.staged.size;
      if (item.state === "attaching") {
        return sum + (item.stagingBytes ?? item.promoting?.size ?? 0);
      }
      return sum;
    }, 0);
  const settle = (key: string, next: Attaching) =>
    items.some((item) => item.key === key) &&
    set(items.map((item) => (item.key === key ? next : item)));
  const refused = (key: string, name: string, message: string): Attaching => ({
    key,
    state: "failed",
    name,
    message,
  });
  const stageBytes = (key: string, name: string, bytes: Uint8Array) => {
    if (bytes.byteLength > ATTACHMENT_MAX_BYTES) {
      settle(key, refused(key, name, tooLarge(name)));
      return;
    }
    if (stagedBytes(key) + bytes.byteLength > STAGED_MESSAGE_MAX_BYTES) {
      settle(key, refused(key, name, tooLargeForWaitingMessage()));
      return;
    }
    const id = crypto.randomUUID();
    const record = { id, computer, name, size: bytes.byteLength, bytes };
    void stagedAttachmentStore()
      .put(record)
      .then(
        () => {
          if (!items.some((item) => item.key === key)) {
            void stagedAttachmentStore()
              .remove(id)
              .catch(() => {});
            return;
          }
          settle(key, {
            key,
            state: "staged",
            staged: { id, name, size: bytes.byteLength },
          });
        },
        (error) => settle(key, refused(key, name, stagedStorageProblem(error))),
      );
  };
  const add = (
    name: string,
    size: number | undefined,
    source: () => Promise<AttachSource> | string,
  ) => {
    const key = `attachment-${++count}`;
    const taken = items.filter((item) => item.state !== "failed").length;
    const away = isAway();
    const loading =
      taken >= ATTACHMENTS_PER_MESSAGE
        ? `Only ${ATTACHMENTS_PER_MESSAGE} go with one message`
        : away &&
            size !== undefined &&
            size <= ATTACHMENT_MAX_BYTES &&
            stagedBytes() + size > STAGED_MESSAGE_MAX_BYTES
          ? tooLargeForWaitingMessage()
          : source();
    const keeper = keep();
    if (typeof loading === "string" || (!away && !keeper)) {
      set([
        ...items,
        refused(key, name, typeof loading === "string" ? loading : "Can't be attached here"),
      ]);
      return;
    }
    set([
      ...items,
      {
        key,
        state: "attaching",
        name,
        ...(away && size !== undefined ? { stagingBytes: size } : {}),
      },
    ]);
    if (away) {
      void loading.then(
        (loaded) => stageBytes(key, loaded.name, loaded.bytes),
        () => settle(key, refused(key, name, "Couldn't be attached")),
      );
      return;
    }
    if (!keeper) return;
    void loading.then(
      (loaded) =>
        keeper(loaded).then(
          (result) =>
            settle(
              key,
              result.ok
                ? { key, state: "ready", attachment: result.attachment }
                : refused(key, name, result.message),
            ),
          (error) => {
            const code = problemOf(error).code;
            if (code === COMPUTER_AWAY) stageBytes(key, loaded.name, loaded.bytes);
            else
              settle(
                key,
                refused(
                  key,
                  name,
                  code === COMPUTER_DIDNT_ANSWER ? UNCONFIRMED : "Couldn't be attached",
                ),
              );
          },
        ),
      () => settle(key, refused(key, name, "Couldn't be attached")),
    );
  };
  return {
    get items(): readonly Attaching[] {
      return items;
    },
    addFile: (file: File) =>
      add(file.name, file.size, () =>
        file.size > ATTACHMENT_MAX_BYTES
          ? tooLarge(file.name)
          : file
              .arrayBuffer()
              .then((buffer) => ({ name: file.name, bytes: new Uint8Array(buffer) })),
      ),
    remove: (key: string) => {
      const target = items.find((item) => item.key === key);
      set(items.filter((item) => item.key !== key));
      if (target?.state === "staged") {
        void stagedAttachmentStore()
          .remove(target.staged.id)
          .catch(() => {});
      } else if (target?.state === "attaching" && target.promoting) {
        void stagedAttachmentStore()
          .remove(target.promoting.id)
          .catch(() => {});
      }
    },
    /** Uploads any staged files still sitting in the draft once its computer is back. */
    promoteStaged: () => {
      const keeper = keep();
      if (!keeper || isAway()) return;
      const toPromote = items.filter((item): item is Staged => item.state === "staged");
      if (!toPromote.length) return;
      const promotingKeys = new Set(toPromote.map((item) => item.key));
      set(
        items.map((item) =>
          item.state === "staged" && promotingKeys.has(item.key)
            ? { key: item.key, state: "attaching", name: item.staged.name, promoting: item.staged }
            : item,
        ),
      );
      for (const item of toPromote) {
        const ref = item.staged;
        void stagedAttachmentStore()
          .get(ref.id)
          .then((record) => {
            if (!record) {
              settle(
                item.key,
                refused(
                  item.key,
                  ref.name,
                  `${ref.name} is no longer on this device. Attach it again.`,
                ),
              );
              return;
            }
            return keeper({ name: record.name, bytes: record.bytes }).then(
              (result) => {
                void stagedAttachmentStore()
                  .remove(ref.id)
                  .catch(() => {});
                settle(
                  item.key,
                  result.ok
                    ? { key: item.key, state: "ready", attachment: result.attachment }
                    : refused(item.key, ref.name, result.message),
                );
              },
              (error) => {
                const code = problemOf(error).code;
                if (code === COMPUTER_AWAY || code === COMPUTER_DIDNT_ANSWER) {
                  settle(item.key, { key: item.key, state: "staged", staged: ref });
                } else {
                  settle(item.key, refused(item.key, ref.name, "Couldn't be attached"));
                }
              },
            );
          })
          .catch(() => settle(item.key, refused(item.key, ref.name, "Couldn't be attached")));
      }
    },
    /** Copies Matter already keeps, and staged files kept on this device, back
     * in the draft as far as one message carries them, to send again: a refused
     * message's, an edited waiting message's, or one Stop gave back. Gives the
     * keys they came back under, and those that didn't fit. */
    restore: (
      attachments: readonly Attachment[],
      staged: readonly StagedAttachmentRef[] = [],
    ): { keys: string[]; left: Attachment[]; leftStaged: StagedAttachmentRef[] } => {
      const taken = items.filter((item) => item.state !== "failed").length;
      const room = Math.max(0, ATTACHMENTS_PER_MESSAGE - taken);
      const fitReady = attachments
        .slice(0, room)
        .map((attachment): Ready => ({ key: `attachment-${++count}`, state: "ready", attachment }));
      const leftReady = attachments.slice(fitReady.length);
      const stagedRoom = Math.max(0, room - fitReady.length);
      const fitStaged = staged
        .slice(0, stagedRoom)
        .map((each): Staged => ({ key: `attachment-${++count}`, state: "staged", staged: each }));
      const leftStaged = staged.slice(fitStaged.length);
      const fit: Attaching[] = [...fitReady, ...fitStaged];
      if (fit.length) set([...items, ...fit]);
      return { keys: fit.map((item) => item.key), left: leftReady, leftStaged };
    },
    /** The ones that went leave (without deleting staged bytes, now owned by
     * the outbox), and so do the refused ones. */
    sent: (keys: readonly string[]) =>
      set(
        items.filter(
          (item) =>
            item.state === "attaching" ||
            ((item.state === "ready" || item.state === "staged") && !keys.includes(item.key)),
        ),
      ),
    /** Removes staged chips when their computer is removed or unpaired. */
    dropStaged: () => {
      if (
        !items.some(
          (item) =>
            item.state === "staged" ||
            (item.state === "attaching" &&
              (item.stagingBytes !== undefined || item.promoting !== undefined)),
        )
      ) {
        return;
      }
      set(
        items.filter(
          (item) =>
            item.state !== "staged" &&
            !(
              item.state === "attaching" &&
              (item.stagingBytes !== undefined || item.promoting !== undefined)
            ),
        ),
      );
    },
  };
}
type DraftAttachments = ReturnType<typeof draftAttachments>;

/** The ones kept on the computer and ready to go. */
const readyOf = (items: readonly Attaching[]): Ready[] =>
  items.flatMap((item) => (item.state === "ready" ? [item] : []));

/** The ones kept on this device waiting for their computer. */
const stagedOf = (items: readonly Attaching[]): Staged[] =>
  items.flatMap((item) => (item.state === "staged" ? [item] : []));

/** How the composer shows them: each copy made by its preview. */
const shownAttachments = (items: readonly Attaching[]): ConversationAttachment[] =>
  items.map((item) =>
    item.state === "ready"
      ? { key: item.key, state: "ready", attachment: publicAttachment(item.attachment) }
      : item.state === "staged"
        ? { key: item.key, state: "staged", name: item.staged.name }
        : item.state === "attaching"
          ? { key: item.key, state: "attaching", name: item.name }
          : item,
  );

type Draft = {
  /** Where its files are kept: its conversation's computer's agents, as the
   * composer drawing it last reached them; none outside Matter's page. */
  via: Keep;
  /** Whether its computer is currently away. */
  away: boolean;
  attachments: DraftAttachments;
  listeners: Set<() => void>;
  /** What it holds now, one value while nothing changes. `left` says which
   * files didn't come back after Matter started again, until a message goes. */
  held: { items: readonly Attaching[]; gluons: readonly GluonRef[]; left?: string };
  change(held: Draft["held"]): void;
};

/** What a person reads about files a restart left behind. */
const leftBehind = (files: readonly string[]) =>
  `${new Intl.ListFormat("en", { type: "conjunction" }).format(files)} didn't come back after Matter restarted. Attach ${files.length === 1 ? "it" : "them"} again.`;

/** One composer's attachments, by the conversation they go to: what was
 * attached stays while the window closes. Through a restart its gluons and
 * staged offline files come back whole, and its server-side files are named as
 * left behind: Matter clears their copies as it starts. */
const draftOf = perConversation((conversation: DraftPlace, computer): Draft => {
  const listeners = new Set<() => void>();
  const kept = keptAttached(computer, conversation);
  const keep = (held: Draft["held"]) => {
    const files = held.items.flatMap((item) =>
      item.state === "ready"
        ? [item.attachment.name]
        : item.state === "attaching" &&
            item.stagingBytes === undefined &&
            item.promoting === undefined
          ? [item.name]
          : [],
    );
    const staged = held.items.flatMap((item): StagedAttachmentRef[] =>
      item.state === "staged"
        ? [item.staged]
        : item.state === "attaching" && item.promoting
          ? [item.promoting]
          : [],
    );
    keepAttached(computer, conversation, {
      files,
      ...(staged.length ? { staged } : {}),
      gluons: held.gluons,
    });
  };
  const made: Draft = {
    via: undefined,
    away: false,
    listeners,
    held: {
      items: [],
      gluons: kept.gluons,
      ...(kept.files.length ? { left: leftBehind(kept.files) } : {}),
    },
    attachments: draftAttachments(
      computer,
      () => made.via,
      () => made.away,
      (items) => made.change({ ...made.held, items }),
      kept.staged ?? [],
    ),
    change: (held) => {
      made.held = held;
      keep(held);
      for (const listener of [...listeners]) listener();
    },
  };
  made.held = { ...made.held, items: made.attachments.items };
  onStagedComputerCleared((cleared) => {
    if (cleared === computer) made.attachments.dropStaged();
  });
  // Said once: the server-side files are no longer kept as carried.
  if (kept.files.length) keep(made.held);
  return made;
});

/**
 * What the person attaches to the next message in `conversation`: `composer` is
 * `ConversationComposer`'s `attachments`, and `gluons` its `gluons`. `ready()`
 * gives the records a message carries, `staged()` gives files kept on this
 * device while away, and `gluons.items` its gluons, which go with it, then
 * `sent` says what went. Matter keeps each live copy; staged files stay in
 * IndexedDB until uploaded or removed.
 */
export function useAttachments(conversation: DraftPlace) {
  const draft = draftOf(useConversationComputer(), conversation);
  const away = useComputerAway();
  // Its files go to its conversation's computer, as the host it is drawn under reaches it.
  const agent = useContext(ConversationHostContext)?.connection.agent;
  useLayoutEffect(() => {
    draft.via = agent && ((source: AttachSource) => agent.attach(source));
    draft.away = away;
  }, [draft, agent, away]);
  useEffect(() => {
    if (!away && agent) draft.attachments.promoteStaged();
  }, [draft, agent, away]);
  const held = useSyncExternalStore(
    (listener) => {
      draft.listeners.add(listener);
      return () => draft.listeners.delete(listener);
    },
    () => draft.held,
  );
  const setGluons = useMemo(
    () => (gluons: readonly GluonRef[]) => draft.change({ ...draft.held, gluons }),
    [draft],
  );
  /** What a message Stop gave back, an edited waiting message, or a refused
   * message carried, back in the draft: its attachments by the records of
   * Matter's copies, its staged files kept on this device, as far as one
   * message carries them, and its gluons the draft doesn't hold yet. */
  const giveBack = useMemo(
    (): Carry => (went: TakenBack, staged?: readonly StagedAttachmentRef[]) => {
      const files = draft.attachments.restore(went.attachments ?? [], staged ?? []);
      const missing = [
        ...files.left.map((left) =>
          notBack(left.name, { message: "One message carries no more." }),
        ),
        ...files.leftStaged.map((left) =>
          notBack(left.name, { message: "One message carries no more." }),
        ),
      ];
      if (files.leftStaged.length) {
        void stagedAttachmentStore()
          .removeMany(files.leftStaged.map((each) => each.id))
          .catch(() => {});
      }
      const gluons = newGluons(draft.held.gluons, went.gluons ?? []);
      if (gluons.length) draft.change({ ...draft.held, gluons: [...draft.held.gluons, ...gluons] });
      return { files: files.keys, gluons, missing };
    },
    [draft],
  );
  return useMemo(
    () => ({
      composer: {
        items: shownAttachments(held.items),
        addFiles: (files: readonly File[]) => {
          for (const file of files) draft.attachments.addFile(file);
        },
        remove: draft.attachments.remove,
      },
      gluons: { items: held.gluons, change: setGluons },
      ready: () => readyOf(held.items),
      staged: () => stagedOf(held.items),
      giveBack,
      /** Whether the draft carries nothing, attached or added, so a refused
       * message's can come back whole. */
      carriesNothing: () => held.items.length === 0 && held.gluons.length === 0,
      /** A refused message's attachments and gluons, back in a draft that
       * carries nothing (`carriesNothing`). */
      restore: (went: { attachments: readonly Attachment[]; gluons: readonly GluonRef[] }) => {
        draft.attachments.restore(went.attachments);
        setGluons(went.gluons);
      },
      /** What went with a message, as `ready()`, `staged()` and `gluons` gave
       * it, or a copy kept with a queued message: it leaves. */
      sent: (went: {
        ready: readonly Pick<Ready, "key">[];
        staged?: readonly Pick<Staged, "key">[];
        gluons: readonly GluonRef[];
      }) => {
        draft.attachments.sent([
          ...went.ready.map((item) => item.key),
          ...(went.staged ?? []).map((item) => item.key),
        ]);
        const keys = new Set(went.gluons.map(gluonKey));
        const { left: _said, ...rest } = draft.held;
        draft.change({
          ...rest,
          gluons: rest.gluons.filter((gluon) => !keys.has(gluonKey(gluon))),
        });
      },
      /** Which files a restart left behind, until the next message goes. */
      left: held.left,
    }),
    [draft, held, giveBack, setGluons],
  );
}

/** How many more files a conversation's draft takes. */
export function filesRoom(computer: string, conversation: DraftPlace): number {
  const taken = draftOf(computer, conversation).held.items.filter(
    (item) => item.state !== "failed",
  ).length;
  return Math.max(0, ATTACHMENTS_PER_MESSAGE - taken);
}

/** Copies Matter keeps, into a conversation's draft: the keys they go under. */
export function keepInDraft(
  computer: string,
  conversation: DraftPlace,
  attachments: readonly Attachment[],
): string[] {
  return draftOf(computer, conversation).attachments.restore(attachments).keys;
}
