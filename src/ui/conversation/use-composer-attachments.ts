// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/ChatComposer.tsx
import {
  type RefObject,
  useContext,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { QUOTES_PER_MESSAGE } from "../../sdk/context-items.ts";
import { GLUON_LIMITS, type GluonRef, gluonKey } from "../../sdk/gluons.ts";
import { GluonHostContext } from "../gluons/host.ts";
import type { ConversationAttachment, ConversationComposerProps } from "./Composer.tsx";
import { type Chip, inRow } from "./message-draft.ts";

const NONE: readonly GluonRef[] = [];
const NO_FILES: readonly ConversationAttachment[] = [];

export function useComposerAttachments(
  { draft, onDraftChange: setDraft, attachments, gluons, ref }: ConversationComposerProps,
  input: RefObject<HTMLTextAreaElement | null>,
  /** Its line takes a chip out without opening. */
  resting: boolean,
) {
  const attached = attachments?.items ?? NO_FILES;
  const held = gluons?.items ?? NONE;
  // Gluons come only through Matter's page, which draws their picker and boxes.
  const gluing = useContext(GluonHostContext) !== null && gluons !== undefined;
  // The chips over the box, in the order added, as its host holds them now.
  const row = inRow(draft.chips, attached, held);
  const files = useRef<HTMLInputElement>(null);
  const adder = useRef<HTMLButtonElement>(null);
  // Its peeks draw beside the box, never in it.
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [adding, setAdding] = useState<"menu" | "gluons">();
  const addGluon = (gluon: GluonRef) => {
    if (!held.some((each) => gluonKey(each) === gluonKey(gluon))) gluons?.change([...held, gluon]);
  };
  const removeGluon = (key: string) =>
    gluons?.change(held.filter((each) => gluonKey(each) !== key));
  // More than one message carries waits, all shown, until the person takes some out.
  const over = held.length > GLUON_LIMITS.carried;
  /** The + menu or the picker closes, and the focus goes back to +. */
  const closeAdding = () => {
    setAdding(undefined);
    adder.current?.focus();
  };
  const attaching = attached.some((item) => item.state === "attaching");
  // A file attached or a gluon added takes its place in the row once seen,
  // so what is added after it comes after it.
  useEffect(() => {
    if (!sameChips(row, draft.chips)) setDraft({ ...draft, chips: row });
  }, [row, draft, setDraft]);
  useImperativeHandle(
    ref,
    () => ({
      quote: (quote) => {
        if (row.filter((chip) => chip.kind === "quote").length >= QUOTES_PER_MESSAGE) return;
        setDraft({ ...draft, chips: [...row, { kind: "quote", id: crypto.randomUUID(), quote }] });
        input.current?.focus();
      },
      focus: () => input.current?.focus(),
    }),
    [draft, row, setDraft, input],
  );
  const remove = (chip: Chip) => {
    if (chip.kind === "quote" || chip.kind === "path")
      setDraft({ ...draft, chips: row.filter((each) => each.id !== chip.id) });
    else if (chip.kind === "file") attachments?.remove(chip.id);
    else removeGluon(chip.id);
    if (!resting) input.current?.focus();
  };
  return {
    attached,
    held,
    gluing,
    row,
    files,
    adder,
    box,
    setBox,
    adding,
    setAdding,
    addGluon,
    removeGluon,
    over,
    closeAdding,
    attaching,
    remove,
  };
}

/** The same chips in the same order. */
const sameChips = (a: readonly Chip[], b: readonly Chip[]) =>
  a.length === b.length && a.every((chip, index) => chip.id === b[index]?.id);
