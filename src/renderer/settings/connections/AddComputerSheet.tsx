import { useAtom } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import {
  Button,
  FieldRow,
  ListState,
  ModalBackdrop,
  ModalPanel,
  ProblemNotice,
  TextField,
} from "@matter/ui";
import {
  type FormEvent,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import {
  type FoundView,
  KNOCK_AGAIN_MS,
  type ReachedComputer,
} from "../../../contract/computers.ts";
import { type Problem, problemOf } from "../../../sdk/errors.ts";
import { WaitingLine } from "../../../ui/waiting.tsx";
import type { Roster } from "../../bridges.ts";
import { type AddAsked, addAskedAtom, factsAtom } from "../../shell/computers.ts";

/** A word to the server that didn't arrive: nowhere on the page says it. */
const untold = (cause: unknown) => {
  console.error("Matter couldn't tell its server about Add a computer:", cause);
};

/** A roster that adds a computer by its link: Matter's window's. */
export type AddsByLink = Extract<Roster, { kind: "link" }>;

/** Four digits for the person to compare with the other computer's card. */
const freshCode = () =>
  String((crypto.getRandomValues(new Uint32Array(1))[0] ?? 0) % 10_000).padStart(4, "0");

/** A computer on the person's Tailscale network to ask with no link: its
 * name there, or its address, and the name the sheet says; for a card's
 * own, `expects`, that card's computer by its ID, which alone may answer. */
export interface Knocked {
  readonly peer: string;
  readonly name: string;
  readonly expects?: string;
}

/** What Add a computer finds on the person's Tailscale network while it is
 * open: read as it opens, then each change the server tells. */
function useFound(computers: AddsByLink): FoundView {
  const [found, setFound] = useState<FoundView>({ kind: "looking" });
  useEffect(() => {
    let live = true;
    const off = computers.onFound((view) => live && setFound(view));
    computers.found().then((view) => live && setFound(view), untold);
    return () => {
      live = false;
      off();
    };
  }, [computers]);
  return found;
}

/** Adding is pairing: a computer of the person's own found on their
 * Tailscale network, asked with no link (`knocks`, a card's own, asks at
 * once), or the other computer's link pasted; then the code to compare while
 * the person answers that computer's card. A failure says what to do, and
 * the link stays for another try; a knock nobody answered offers Try again.
 * Closing it stops waiting. For a row's Pair again (`pairs`) it takes that
 * computer's link alone, and it is the person's own: no agent's ask takes it. */
export function AddComputerSheet({
  computers,
  pairs,
  knocks,
  onClose,
}: {
  computers: AddsByLink;
  pairs?: ReachedComputer;
  knocks?: Knocked;
  onClose(): void;
}) {
  const heading = useId();
  const registry = useContext(RegistryContext);
  const found = useFound(computers);
  const [link, setLink] = useState("");
  const [asking, setAsking] = useState<{ code: string } | null>(null);
  /** The computer asked with no link, the code shown, and why the ask
   * ended where Try again is offered. */
  const [knocking, setKnocking] = useState<
    | (Knocked & {
        readonly code: string;
        readonly ended?: Problem | undefined;
        /** Asking which computer holds the card's address now, before naming it. */
        readonly finding?: true;
      })
    | null
  >(null);
  const [problem, setProblem] = useState<Problem>();
  /** When the computer last asked takes another ask, while that is ahead. */
  const [againAt, setAgainAt] = useState<number>();
  useEffect(() => {
    if (againAt === undefined) return;
    const timer = setTimeout(() => setAgainAt(undefined), Math.max(0, againAt - Date.now()));
    return () => clearTimeout(timer);
  }, [againAt]);
  /** Why the last knock from the list didn't add its computer. */
  const [knockProblem, setKnockProblem] = useState<Problem>();
  const stop = useRef<AbortController | null>(null);
  // Gone with Settings or its page, the wait ends: a yes given later there adds nothing.
  useEffect(() => () => stop.current?.abort(), []);
  // The agent's ask this sheet shows for, while it is live: only its add and
  // its close name it.
  const [offered, setOffered] = useAtom(addAskedAtom);
  const [mine, setMine] = useState<string | null>(null);
  // Shown, no window reaches an agent until it closes; closed, its ask ends.
  const closing = useEffectEvent(() => {
    void computers.addClosed(mine).catch(untold);
    if (mine !== null) setOffered((held) => (held?.ask === mine ? undefined : held));
  });
  const opening = useEffectEvent(() => void computers.addShown(null).catch(untold));
  useEffect(() => {
    opening();
    return () => closing();
  }, []);
  // An ask is taken up while nothing is typed; else the person is adding one
  // already. Ended unanswered, its sheet goes if nothing is typed, and one
  // typed in stays the person's own.
  const offer = useEffectEvent((said: AddAsked) => {
    const untouched = !pairs && !knocks && !asking && !knocking && !link.trim();
    if (said.live && said.ask !== mine) {
      if (!untouched) {
        setOffered(undefined);
        void computers.addDeclined(said.ask, "busy").catch(untold);
        return;
      }
      setMine(said.ask);
      void computers.addShown(said.ask).catch(untold);
    } else if (!said.live && said.ask === mine) {
      setMine(null);
      setOffered(undefined);
      if (untouched) onClose();
    }
  });
  useEffect(() => {
    if (offered) offer(offered);
  }, [offered]);
  const close = () => {
    stop.current?.abort();
    onClose();
  };
  /** Waits for `adding` with `stop`'s signal: closed once added, its
   * failure handed to `failed` unless the person stopped waiting. */
  const waitFor = async (
    adding: (signal: AbortSignal) => Promise<ReachedComputer>,
    failed: (problem: Problem) => void,
  ) => {
    const aborted = new AbortController();
    stop.current = aborted;
    setProblem(undefined);
    setKnockProblem(undefined);
    try {
      const added = await adding(aborted.signal);
      // Paired, or its kept session still good: tried now, whatever its
      // reach was waiting out.
      registry.get(factsAtom)[added.id]?.tryNow?.();
      if (!aborted.signal.aborted) onClose();
    } catch (cause) {
      if (!aborted.signal.aborted) failed(problemOf(cause));
    }
  };
  const add = (event: FormEvent) => {
    event.preventDefault();
    if (asking || knocking || !link.trim()) return;
    const code = freshCode();
    setAsking({ code });
    void waitFor(
      (signal) => computers.add(link.trim(), code, mine, pairs?.id ?? null, signal),
      (failed) => {
        setProblem(failed);
        setAsking(null);
      },
    );
  };
  /** Asks `knocked` with no link, a new code each time. Nobody answering
   * there in two minutes offers Try again, as any failure of a card's own
   * ask does; another goes back to the list, saying it. */
  const knock = (knocked: Knocked) => {
    const code = freshCode();
    // A card's knock names whichever computer holds its address now, as
    // that computer's card will, never the name the card kept.
    // Try again hands back the ask that ended: the end goes, or it would hide the new code.
    setKnocking({
      ...knocked,
      code,
      ended: undefined,
      ...(knocked.expects === undefined ? {} : { finding: true }),
    });
    void waitFor(
      async (signal) => {
        const at =
          knocked.expects === undefined
            ? knocked
            : { ...knocked, ...(await computers.knockAt(knocked.peer)) };
        if (!signal.aborted) setKnocking({ ...at, code, ended: undefined });
        return computers.knock(at.peer, code, mine, knocked.expects ?? null, signal);
      },
      (failed) => {
        // A card's own ask has no list to go back to.
        // Unanswered, or asked again too soon: that computer takes the next
        // ask only after a minute, so Try again waits that minute.
        if (failed.code === "COMPUTER_KNOCK_UNANSWERED" || failed.code === "COMPUTER_KNOCK_WAITS")
          setAgainAt(Date.now() + KNOCK_AGAIN_MS);
        if (failed.code === "COMPUTER_KNOCK_UNANSWERED" || knocks)
          return setKnocking({ ...knocked, code, ended: failed });
        setKnocking(null);
        setKnockProblem(failed);
      },
    );
  };
  // A card's Connect asks at once, once.
  const knockFirst = useEffectEvent(() => knocks && knock(knocks));
  useEffect(() => knockFirst(), []);
  return (
    <ModalBackdrop onClose={close} label="Close Add a computer">
      <ModalPanel width="narrow" className="computers-sheet" aria-labelledby={heading}>
        <h2 id={heading} className="pairing-sheet-title">
          {pairs ? `Pair ${pairs.name} again` : "Add a computer"}
        </h2>
        {mine !== null && (
          <p className="pairing-sheet-line">An agent asked you to add a computer.</p>
        )}
        {knocking ? (
          knocking.finding ? (
            <WaitingLine atOnce>Finding it on your Tailscale network…</WaitingLine>
          ) : knocking.ended ? (
            <>
              <ProblemNotice problem={knocking.ended} />
              <div className="pairing-sheet-actions">
                <Button variant="ghost" onClick={close}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  disabled={againAt !== undefined}
                  onClick={() => knock(knocking)}
                >
                  Try again
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="pairing-sheet-line">
                Check that {knocking.name} shows {knocking.code}, then press Allow there.
              </p>
              <output className="computers-code" aria-label="Code">
                {knocking.code}
              </output>
              <div className="pairing-sheet-actions">
                <Button variant="ghost" onClick={close}>
                  Cancel
                </Button>
              </div>
            </>
          )
        ) : asking ? (
          <>
            <p className="pairing-sheet-line">
              Check that the other computer shows this code, then press Pair there.
            </p>
            <output className="computers-code" aria-label="Code">
              {asking.code}
            </output>
            <div className="pairing-sheet-actions">
              <Button variant="ghost" onClick={close}>
                Cancel
              </Button>
            </div>
          </>
        ) : (
          <>
            {!pairs && <FoundList found={found} problem={knockProblem} onAdd={knock} />}
            <form className="computers-form" onSubmit={add}>
              {/* Under the list, the paste is the other way: said so first. */}
              {!pairs && <h3 className="computers-found-title">Or paste a pairing link</h3>}
              {/* One left edge for the words, the label and a failure. */}
              <p className="matter-field-hint">
                {pairs ? `On ${pairs.name}` : "On the other computer"}, open Settings → Connections
                and, with Remote access on, press Pair a phone and copy its link. Agents on this
                computer will be able to work on that one.
              </p>
              <FieldRow label="Pairing link">
                <TextField
                  // Back after a failure, the field has the keyboard again: Escape, paste, a new try.
                  autoFocus
                  value={link}
                  onChange={(event) => setLink(event.target.value)}
                  spellCheck={false}
                  autoComplete="off"
                  invalid={problem !== undefined}
                />
              </FieldRow>
              {problem && <ProblemNotice problem={problem} />}
              <div className="pairing-sheet-actions">
                <Button variant="ghost" onClick={close}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" disabled={!link.trim()}>
                  {pairs ? "Pair" : "Add"}
                </Button>
              </div>
            </form>
          </>
        )}
      </ModalPanel>
    </ModalBackdrop>
  );
}

/** The person's own computers found on their Tailscale network, each with
 * Add, which asks it with no link; while none is found, one quiet line. A
 * knock's failure is said under them. */
function FoundList({
  found,
  problem,
  onAdd,
}: {
  found: FoundView;
  problem: Problem | undefined;
  onAdd(knocked: Knocked): void;
}) {
  const heading = useId();
  return (
    <section className="computers-found" aria-labelledby={heading}>
      <h3 id={heading} className="computers-found-title">
        On your Tailscale network
      </h3>
      {found.kind === "looking" ? (
        <ListState tone="loading">Looking for your computers…</ListState>
      ) : found.kind === "failed" ? (
        // Tailscale missing, signed out or silent: its own words, never "none".
        <ProblemNotice problem={found.problem} />
      ) : found.computers.length === 0 ? (
        <p className="computers-found-none">No other computer there runs Matter now.</p>
      ) : (
        <ul className="computers-found-rows">
          {found.computers.map(({ name, peer }) => (
            <li key={peer} className="computers-found-row">
              <span className="computers-found-name">{name}</span>
              <Button size="sm" aria-label={`Add ${name}`} onClick={() => onAdd({ peer, name })}>
                Add
              </Button>
            </li>
          ))}
        </ul>
      )}
      {problem && <ProblemNotice problem={problem} />}
    </section>
  );
}
