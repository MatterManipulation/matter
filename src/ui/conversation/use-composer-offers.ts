// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/ChatComposer.tsx
import {
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Command } from "../../sdk/agent-commands.ts";
import type { FolderEntry, FolderFound } from "../../sdk/agent-controls.ts";
import { CONTEXT_ITEMS_PER_MESSAGE } from "../../sdk/context-items.ts";
import { type Problem, problemOf } from "../../sdk/errors.ts";
import { useEscapeToClose } from "../escape-stack.ts";
import type { ConversationComposerProps, OwnCommand } from "./Composer.tsx";
import {
  matching,
  OFFER_MENU_MAX,
  replaced,
  type Trigger,
  triggerAt,
  withSkill,
} from "./composing.ts";
import { type Chip, contextOfChips } from "./message-draft.ts";

type FolderFinding = Awaited<ReturnType<NonNullable<ConversationComposerProps["find"]>>>;
/** What the menu over the box offers for the word being typed. */
export type Offer =
  | { kind: "own"; command: OwnCommand }
  | { kind: "command"; command: Command }
  | { kind: "skill"; command: Command }
  | { kind: "path"; entry: FolderEntry };

/** What `@` found for what is typed after it: the last answer stays until
 * the next one comes. */
export type Listing =
  | { status: "reading" }
  | { status: "read"; listing: FolderFound }
  | { status: "failed"; problem: Problem };

export function useComposerOffers(
  {
    draft,
    onDraftChange: setDraft,
    commands = [],
    ownCommands = [],
    find,
  }: ConversationComposerProps,
  /** It takes words now; at rest, as one line, it completes none. */
  open: boolean,
  row: readonly Chip[],
  input: RefObject<HTMLTextAreaElement | null>,
  box: HTMLElement | null,
  setUnsent: (problem: Problem | undefined) => void,
) {
  const text = draft.text;
  const placed = useRef<number>(undefined);
  const place = (at: number) => {
    placed.current = at;
  };
  // The word at the caret that the menu over the box completes: a command
  // at the start, a skill or a path anywhere. Escape or Back puts the menu
  // away until the person types on.
  const [caret, setCaret] = useState(text.length);
  const [dismissed, setDismissed] = useState<string>();
  if (dismissed !== undefined && dismissed !== text) setDismissed(undefined);
  const trigger = open && dismissed !== text ? triggerAt(text, caret) : undefined;
  const listing = useFound(find, trigger?.kind === "path" ? trigger.query : undefined);
  const offered = offersFor(trigger, { ownCommands, commands, listing });
  // The row the arrows moved to, for the word it was moved in: typing more
  // starts again from the first.
  const word = trigger ? `${trigger.kind}:${trigger.query}` : "";
  const [active, setActive] = useState({ word: "", index: 0 });
  const menu = useId();
  const chosen = active.word === word ? Math.min(active.index, offered.length - 1) : 0;
  const pick = (offer: Offer) => {
    if (!trigger) return;
    const into = (next: { text: string; caret: number }, chips = draft.chips) => {
      place(next.caret);
      setDraft({ text: next.text, chips });
    };
    switch (offer.kind) {
      case "own": {
        into(replaced(text, trigger, ""));
        void offer.command
          .run()
          .then((result) => setUnsent(result.ok ? undefined : result.problem))
          .catch((error: unknown) => setUnsent(problemOf(error)));
        return;
      }
      case "command":
        return into(replaced(text, trigger, `/${offer.command.name} `));
      case "skill":
        return into(withSkill(text, trigger, offer.command));
      case "path": {
        if (listing?.status !== "read") return;
        const chip = pathChip(listing.listing, offer.entry);
        const kept = row.some((each) => each.kind === "path" && each.id === chip.id);
        const room = contextOfChips(row).length < CONTEXT_ITEMS_PER_MESSAGE;
        if (!kept && !room) {
          setUnsent({
            message: "That file or folder didn’t fit. Remove an item from the message to add it.",
          });
          return;
        }
        setUnsent(undefined);
        return into(replaced(text, trigger, ""), kept ? row : [...row, chip]);
      }
    }
  };
  // Where the caret goes once the box holds what was put in it.
  useLayoutEffect(() => {
    const at = placed.current;
    if (at === undefined) return;
    placed.current = undefined;
    input.current?.setSelectionRange(at, at);
    setCaret(at);
  }, [draft, input]);
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (trigger && (offered.length > 0 || listing)) {
      const offer = offered[chosen];
      if (offer && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive({ word, index: (chosen + step + offered.length) % offered.length });
        return true;
      }
      if (offer && (event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
        event.preventDefault();
        pick(offer);
        return true;
      }
    }
    return false;
  };
  // With no folder, `@` offers nothing and no menu opens.
  const showsMenu =
    trigger !== undefined &&
    (offered.length > 0 || (trigger.kind === "path" && find !== undefined));
  // A layer of Escape's one stack, over the box's own (`useResting`, called first).
  useEscapeToClose(
    () => setDismissed(text),
    showsMenu,
    () => box,
  );
  return { menu, trigger, offered, listing, chosen, pick, showsMenu, setCaret, place, onKey };
}

/** What `@` finds for `query`, asked of main each time it changes: the
 * newest ask wins, main ending the one before, and an older answer arriving
 * late is left unread. None without a folder or a `@`. */
function useFound(
  find: ((query: string) => Promise<FolderFinding>) | undefined,
  query: string | undefined,
): Listing | undefined {
  const [found, setFound] = useState<Listing>();
  const findNow = useEffectEvent((typed: string) => find?.(typed));
  useEffect(() => {
    const asking = query === undefined ? undefined : findNow(query);
    if (!asking) {
      setFound(undefined);
      return;
    }
    let live = true;
    asking.then(
      (answer) => {
        if (live)
          setFound(
            answer.ok
              ? { status: "read", listing: answer }
              : { status: "failed", problem: answer.problem },
          );
      },
      (error: unknown) => {
        if (live) setFound({ status: "failed", problem: problemOf(error) });
      },
    );
    return () => {
      live = false;
    };
  }, [query]);
  return query === undefined || !find ? undefined : (found ?? { status: "reading" });
}

/** What the menu offers for `trigger`: Matter's commands with the
 * engine's, Matter's first where they fit as well and shadowing the
 * engine's by name; the engine's skills; or the paths that fit. */
function offersFor(
  trigger: Trigger | undefined,
  from: { ownCommands: readonly OwnCommand[]; commands: readonly Command[]; listing?: Listing },
): Offer[] {
  if (!trigger) return [];
  switch (trigger.kind) {
    case "command": {
      const names = new Set(from.ownCommands.map((command) => command.name));
      const offers: { name: string; offer: Offer }[] = [
        ...from.ownCommands.map((command) => ({
          name: command.name,
          offer: { kind: "own" as const, command },
        })),
        ...from.commands
          .filter((command) => !names.has(command.name))
          .map((command) => ({ name: command.name, offer: { kind: "command" as const, command } })),
      ];
      return matching(offers, trigger.query, OFFER_MENU_MAX).map(({ offer }) => offer);
    }
    case "skill":
      return matching(
        from.commands.filter((command) => command.skill),
        trigger.query,
        OFFER_MENU_MAX,
      ).map((command): Offer => ({ kind: "skill", command }));
    case "path":
      // Main found and ranked them.
      return from.listing?.status === "read"
        ? from.listing.listing.entries.map((entry): Offer => ({ kind: "path", entry }))
        : [];
  }
}

/** A path picked after `@`, as a chip: the file or folder by its whole path
 * on this system, named by its path in the conversation's folder. */
function pathChip(listing: FolderFound, entry: FolderEntry): Chip {
  const path = [listing.root, ...entry.path.split("/")].join(listing.separator);
  return {
    kind: "path",
    id: path,
    item: entry.folder
      ? { kind: "file", path, title: `${entry.path}/`, folder: true }
      : { kind: "file", path, title: entry.path },
  };
}
