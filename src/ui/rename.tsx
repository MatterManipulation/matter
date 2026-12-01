// Renaming a thing, by hand or by the agent, the same in every quark: a
// row's menu offers Rename… and Generate name, and its name becomes a field
// for the first. The quark keeps a name (`rename`) and asks its backend for
// one (`nameByAgent`, which calls `Generate.nameFor`).
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { NAME_MAX } from "../sdk/naming.ts";
import { TextField } from "./primitives.tsx";

/** One of the two entries a renameable row's menu offers, in this order. */
export interface RenameEntry {
  readonly label: string;
  /** The agent's entry while it names the thing: it says so and asks nothing. */
  readonly disabled: boolean;
  readonly onSelect: () => void;
}

/** A name's field, in the name's place: Enter or leaving it keeps what was
 * typed, trimmed; Escape keeps the name as it was. Empty or unchanged, nothing
 * is kept (`onDone(null)`). `byKey` says the keyboard ended it. */
export function RenameField({
  name,
  label,
  className,
  onDone,
}: {
  name: string;
  /** What the field is called ("Thread title"). */
  label: string;
  className?: string;
  onDone: (name: string | null, byKey: boolean) => void;
}) {
  const [typed, setTyped] = useState(name);
  // Enter and then the blur it causes end it once.
  const ended = useRef(false);
  const end = (keep: boolean, byKey: boolean) => {
    if (ended.current) return;
    ended.current = true;
    const next = typed.trim();
    onDone(keep && next !== "" && next !== name ? next : null, byKey);
  };
  return (
    <TextField
      size="sm"
      className={className}
      aria-label={label}
      maxLength={NAME_MAX}
      value={typed}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setTyped(event.target.value)}
      onBlur={() => end(true, false)}
      onKeyDown={(event) => {
        // An Enter that only ends a composition names nothing yet.
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          end(true, true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          end(false, true);
        }
      }}
    />
  );
}

/** What the agent's naming answered: a name, or why there is none (`problem`
 * absent: interrupted, nothing to say). `useCall`'s `run` resolves one. */
export type NamingRan<P> =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly problem?: P | undefined };

/**
 * A renameable thing's two menu entries, its field and its states.
 *
 * Rename… shows `field` in the name's place; Generate name asks the agent
 * and keeps its name with `rename`, reading "Naming…" and asking nothing
 * more meanwhile (`naming`: draw the name quieter). The agent's answer is
 * kept only if, when it comes, nothing renamed the thing since it was asked:
 * no rename by hand or new ask here (each ends the ask before it), and the
 * name is still the one it was asked about. Otherwise it is dropped. When the
 * agent can't name it, the name stays and `problem` says why, until the
 * next ask or rename here.
 */
export function useRename<P>({
  name,
  label,
  className,
  focusBack,
  rename,
  nameByAgent,
}: {
  name: string;
  /** What the field is called ("Thread title"). */
  label: string;
  className?: string;
  /** Where the keyboard goes once the field ends by a key: drawn again in
   * the field's place, it takes it then. */
  focusBack?: RefObject<HTMLElement | null>;
  /** Keeps a new name, the person's or the agent's. */
  rename: (name: string) => unknown;
  /** The agent's name for the thing, from the quark's backend. */
  nameByAgent: () => Promise<NamingRan<P>>;
}) {
  const [editing, setEditing] = useState(false);
  const [asked, setAsked] = useState<{ readonly name: string }>();
  const [problem, setProblem] = useState<P>();
  /** The ask whose answer is still wanted: set before anything waits. */
  const going = useRef<{ readonly name: string } | undefined>(undefined);
  /** The name as it is drawn now, for an answer that comes later. */
  const shown = useRef(name);
  useLayoutEffect(() => {
    shown.current = name;
  }, [name]);
  const naming = asked !== undefined && asked.name === name;
  /** The field ended by a key, so the keyboard goes back once it is gone. */
  const byKey = useRef(false);
  useEffect(() => {
    if (editing || !byKey.current) return;
    byKey.current = false;
    focusBack?.current?.focus();
  }, [editing, focusBack]);

  const byAgent = async () => {
    const ask = { name };
    going.current = ask;
    setAsked(ask);
    setProblem(undefined);
    const ran = await nameByAgent();
    if (going.current !== ask) return;
    going.current = undefined;
    setAsked(undefined);
    if (shown.current !== ask.name) return;
    if (ran.ok) {
      if (ran.value !== ask.name) rename(ran.value);
    } else if (ran.problem !== undefined) setProblem(ran.problem);
  };
  const byHand = (typed: string | null, keyed: boolean) => {
    byKey.current = keyed;
    setEditing(false);
    if (typed === null) return;
    going.current = undefined;
    setAsked(undefined);
    setProblem(undefined);
    rename(typed);
  };

  const entries: readonly [RenameEntry, RenameEntry] = [
    { label: "Rename…", disabled: false, onSelect: () => setEditing(true) },
    {
      label: naming ? "Naming…" : "Generate name",
      disabled: naming,
      onSelect: () => void byAgent(),
    },
  ];
  return {
    entries,
    /** The field, in the name's place while the person renames it; else null. */
    field: editing ? (
      <RenameField name={name} label={label} className={className} onDone={byHand} />
    ) : null,
    editing,
    naming,
    problem,
  };
}
