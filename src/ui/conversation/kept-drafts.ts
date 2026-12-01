import type { AgentControlsBridge } from "../../sdk/agent-controls.ts";
import type { GluonRef } from "../../sdk/gluons.ts";
import { type DraftPlace, placeKey } from "./draft-place.ts";
import { attachedSchema, keptSchema } from "./kept-drafts-schema.ts";
import { type Chip, EMPTY_DRAFT, type MessageDraft } from "./message-draft.ts";
import type { StagedAttachmentRef } from "./staged-attachments.ts";
import { type WindowStorage, windowStore } from "./window-store.ts";

// Browser storage is scoped to this Matter home; its format has the same
// owner as the files in the home, and accepts only the current shape.
const PREFIX = "matter:ui:draft:v1:";
/** What a draft carries besides its words and chips (`keepAttached`). */
const ATTACHED = "matter:ui:attached:v1:";
/** The most drafts kept: past it, the one written longest ago goes. */
export const DRAFTS_KEPT = 100;

type Kept = WindowStorage;
const drafts = windowStore(PREFIX, keptSchema, DRAFTS_KEPT);

/** The chips a draft keeps through a restart, as kept. */
function keptChips(chips: readonly Chip[]): (typeof keptSchema.Type)["chips"] {
  return chips.flatMap((chip): (typeof keptSchema.Type)["chips"] =>
    chip.kind === "quote" || chip.kind === "path" ? [chip] : [],
  );
}

/** A conversation's draft as this window kept it last, or none: a side
 * question's ends with it, and one that can't be read starts empty. */
export function keptDraft(
  computer: string,
  conversation: DraftPlace,
  storage: Kept | undefined = globalThis.localStorage,
): MessageDraft {
  if (conversation.kind === "side") return EMPTY_DRAFT;
  try {
    const data = drafts.read(placeKey(computer, conversation), storage);
    if (!data) return EMPTY_DRAFT;
    return {
      text: data.text,
      chips: data.chips.flatMap((chip): Chip[] =>
        chip.kind === "quote" && chip.quote.kind === "text"
          ? [{ kind: "quote", id: chip.id, quote: chip.quote }]
          : chip.kind === "path" && chip.item.kind === "file"
            ? [{ kind: "path", id: chip.id, item: chip.item }]
            : [],
      ),
    };
  } catch {
    return EMPTY_DRAFT;
  }
}

/** Keeps `draft` for when Matter starts again; an empty one leaves nothing.
 * Past DRAFTS_KEPT, the one written longest ago goes. Storage that is full
 * or blocked, or a draft too long to send, keeps nothing: the draft lasts
 * while the window runs. */
export function keepDraft(
  computer: string,
  conversation: DraftPlace,
  draft: MessageDraft,
  now: number,
  storage: Kept | undefined = globalThis.localStorage,
) {
  if (conversation.kind === "side" || !storage) return;
  const key = placeKey(computer, conversation);
  const chips = keptChips(draft.chips);
  try {
    if (!draft.text && !chips.length) drafts.remove(key, storage);
    else
      drafts.write(key, { text: draft.text, chips, at: now }, storage, (key) =>
        attachedStore.remove(key, storage),
      );
    writeSoon();
  } catch {
    // A convenience only: the draft stays in the window while it runs.
  }
}

/** Every draft kept, gone: as a test that draws Matter's own starts. */
export function forgetKeptDrafts(storage: Kept | undefined = globalThis.localStorage) {
  if (keeping) {
    clearTimeout(keeping.writing);
    keeping.writing = undefined;
  }
  if (!storage) return;
  drafts.clear(storage);
  attachedStore.clear(storage);
}

const attachedStore = windowStore(ATTACHED, attachedSchema, DRAFTS_KEPT);
export type Attached = {
  files: readonly string[];
  staged?: readonly StagedAttachmentRef[];
  gluons: readonly GluonRef[];
};
const NOTHING_ATTACHED: Attached = { files: [], gluons: [] };

/** What a conversation's draft carried as this window last kept it, or
 * nothing: a side question's ends with it, and one that can't be read is
 * nothing. */
export function keptAttached(
  computer: string,
  conversation: DraftPlace,
  storage: Kept | undefined = globalThis.localStorage,
): Attached {
  if (conversation.kind === "side") return NOTHING_ATTACHED;
  return attachedStore.read(placeKey(computer, conversation), storage) ?? NOTHING_ATTACHED;
}

/** Keeps what a draft carries for when Matter starts again: one that
 * carries nothing leaves nothing, so these are only as many as the drafts
 * carrying something. */
export function keepAttached(
  computer: string,
  conversation: DraftPlace,
  attached: Attached,
  storage: Kept | undefined = globalThis.localStorage,
) {
  if (conversation.kind === "side" || !storage) return;
  const key = placeKey(computer, conversation);
  try {
    if (!attached.files.length && !attached.gluons.length && !attached.staged?.length)
      attachedStore.remove(key, storage);
    else attachedStore.write(key, attached, storage);
    writeSoon();
  } catch {
    // A convenience only, as a draft's words are.
  }
}

/** How long after a change the window's storage goes to disk at the latest:
 * a crash loses at most this much of what the person wrote. */
export const KEPT_WITHIN_MS = 1_000;
type Keep = AgentControlsBridge["keepDrafts"];
type Keeping = {
  readers: number;
  keep: Keep;
  writing?: ReturnType<typeof setTimeout>;
};
let keeping: Keeping | undefined;
/** What wrote the page's storage for the last box shown: a draft handed
 * into a box none shows is written with it. Every computer's agents write
 * the one page's storage, so any one serves. */
let lastKeep: Keep | undefined;

/** The outboxes showing in this page share one writer: the agents of the
 * first shown box's conversation (`keep`, its host's). The last reader
 * flushes pending storage before disconnecting, so no timer outlives it. */
export function keepDraftsWhileShown(keep: Keep | undefined): () => void {
  if (!keep) return () => {};
  lastKeep = keep;
  keeping ??= { readers: 0, keep };
  const owner = keeping;
  owner.readers += 1;
  return () => {
    owner.readers -= 1;
    if (owner.readers > 0) return;
    flush(owner);
    keeping = undefined;
  };
}

function flush(owner: Keeping) {
  if (owner.writing === undefined) return;
  clearTimeout(owner.writing);
  owner.writing = undefined;
  // A convenience: unwritten, it is written at the browser's own pace.
  void owner.keep().catch(() => {});
}

/** Has main write the window's storage to disk within KEPT_WITHIN_MS of the
 * first change since it last did, however many follow. */
function writeSoon() {
  const owner = keeping;
  // A message handed into a closed box still reaches disk. With no reader
  // to own a deferred write, flush the storage that just changed now.
  if (!owner) {
    void lastKeep?.().catch(() => {});
    return;
  }
  if (owner.writing !== undefined) return;
  owner.writing = setTimeout(() => flush(owner), KEPT_WITHIN_MS);
}
