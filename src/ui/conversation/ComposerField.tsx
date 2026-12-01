// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/ChatComposer.tsx
import type { DragEvent, KeyboardEvent, RefObject } from "react";
import type { Problem } from "../../sdk/errors.ts";
import { droppedGluon, GLUON_DRAG } from "../gluons/dragging.ts";
import { TextAreaField } from "../primitives.tsx";
import type { ConversationComposerProps } from "./Composer.tsx";
import { useControls } from "./controls.ts";
import { ChipRow } from "./draft-attachments.tsx";
import type { useComposerAttachments } from "./use-composer-attachments.ts";
import type { useComposerDictation } from "./use-composer-dictation.ts";
import type { useComposerHistory } from "./use-composer-history.ts";
import type { useComposerOffers } from "./use-composer-offers.ts";

export function ComposerField({
  form,
  input,
  open,
  text,
  chips,
  offers,
  history,
  dictationState,
  attachments,
  owner,
  label,
  placeholder,
  send,
  setUnsent,
  write,
  onKey,
  onFocus,
  enterKeyHint,
}: {
  form: string;
  input: RefObject<HTMLTextAreaElement | null>;
  open: boolean;
  text: string;
  chips: ReturnType<typeof useComposerAttachments>;
  offers: ReturnType<typeof useComposerOffers>;
  history: ReturnType<typeof useComposerHistory>;
  dictationState: ReturnType<typeof useComposerDictation>;
  attachments: ConversationComposerProps["attachments"];
  owner: ConversationComposerProps["owner"];
  label: string;
  placeholder: string;
  send(): Promise<void>;
  setUnsent(problem: Problem | undefined): void;
  write(text: string): void;
  onKey(event: KeyboardEvent<HTMLTextAreaElement>): void;
  onFocus(): void;
  /** What a phone's keyboard writes on its Return key: a new line, or Send (`enterSends`). */
  enterKeyHint: "enter" | "send";
}) {
  const { openFile } = useControls();
  const droppable = (event: DragEvent) =>
    chips.gluing && open && event.dataTransfer.types.includes(GLUON_DRAG);
  return (
    <form
      id={form}
      className="conversation-composer-words"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
        input.current?.focus();
      }}
      // A gluon dropped on the message goes with it.
      onDragOver={(event) => {
        if (droppable(event)) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!droppable(event)) return;
        const gluon = droppedGluon(event.dataTransfer);
        if (!gluon) return;
        event.preventDefault();
        chips.addGluon(gluon);
      }}
    >
      {chips.row.length > 0 && (
        <ChipRow
          chips={chips.row}
          files={chips.attached}
          gluons={chips.held}
          onRemove={chips.remove}
          {...(owner
            ? {
                onOpenPath: (path: string) =>
                  void openFile(owner, path).then((opened) => {
                    if (!opened.ok) setUnsent(opened.problem);
                  }),
              }
            : {})}
          peekInto={chips.box?.parentElement ?? null}
        />
      )}

      <TextAreaField
        aria-label={label}
        placeholder={placeholder}
        rows={2}
        noResize
        value={text}
        disabled={!open}
        ref={input}
        onChange={(event) => {
          if (dictationState.dictating.on && event.target.value.length > text.length)
            dictationState.dictation?.typing?.();
          write(event.target.value);
          offers.setCaret(event.target.selectionStart);
          // Typed over, it is a draft of its own.
          history.setBrowsing(null);
        }}
        onSelect={(event) => offers.setCaret(event.currentTarget.selectionStart)}
        // A pasted screenshot or file goes with the message; pasted text is typed.
        onPaste={(event) => {
          const pasted = [...event.clipboardData.files];
          if (!pasted.length || !attachments) return;
          event.preventDefault();
          attachments.addFiles(pasted);
        }}
        // The arrows move through the list while the caret stays here.
        role="combobox"
        aria-expanded={offers.showsMenu}
        aria-controls={offers.showsMenu ? offers.menu : undefined}
        aria-autocomplete="list"
        {...(offers.showsMenu && offers.offered.length > 0
          ? { "aria-activedescendant": `${offers.menu}-${offers.chosen}` }
          : {})}
        onKeyDown={onKey}
        onFocus={onFocus}
        onKeyUp={history.onKeyUp}
        enterKeyHint={enterKeyHint}
      />
    </form>
  );
}
