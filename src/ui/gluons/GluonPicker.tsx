import { useContext, useEffect, useId, useRef, useState } from "react";
import { type GluonRef, gluonKey } from "../../sdk/gluons.ts";
import type { Problem } from "../../sdk/problems.ts";
import { usePopover } from "../popover.ts";
import { Button, SearchField } from "../primitives.tsx";
import { QuarkIcon } from "../QuarkIcon.tsx";
import { pageInHand } from "../use-compact.ts";
import {
  type GluonFound,
  GluonHostContext,
  type GluonQuark,
  type GluonShowing,
  useGluonShowings,
} from "./host.ts";

/** How long typing rests before Matter searches. */
export const SEARCH_PAUSE_MS = 180;

type Place =
  | { quark: GluonQuark; state: "asking" }
  | { quark: GluonQuark; state: "found"; answer: GluonFound }
  | { quark: GluonQuark; state: "failed"; problem: Pick<Problem, "message" | "guidance"> };

/**
 * Matter's picker: every quark's gluons, recent ones before anything is
 * typed, each quark's place shown before it answers, each item with its
 * owner's line beside its title ("iPhone simulator · On"). A pick toggles:
 * on adds, off removes, held ones show checked. Enter picks the chosen row
 * of the answer to the words typed now, none before their search starts. It stays open for several
 * picks and closes on Escape or a click away.
 */
/** What a gluon is, in a list that holds none. */
export const GLUON_HINT = "Items from your quarks, such as a terminal or a page";

export function GluonPicker({
  held,
  leaveOut,
  onToggle,
  onClose,
}: {
  held: readonly GluonRef[];
  /** A gluon, by `gluonKey`, it never offers: the item its list belongs to. */
  leaveOut?: string;
  onToggle(gluon: GluonRef, on: boolean): void;
  onClose(): void;
}) {
  const host = useContext(GluonHostContext);
  // Each search the picker asks: typing asks one, and so does a quark turned
  // on, with the same words.
  const [asking, setAsking] = useState({ query: "" });
  const { query } = asking;
  const [places, setPlaces] = useState<Place[]>([]);
  // The words `places` answer: until a search of the words typed now
  // starts, they are the last one's, shown but with no row Enter takes.
  const [answered, setAnswered] = useState<string>();
  const [off, setOff] = useState<readonly GluonQuark[]>([]);
  const [active, setActive] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!host) return;
    const controller = new AbortController();
    const typed = asking.query.trim();
    // The first look asks at once; typing waits for a pause.
    const timer = setTimeout(
      () => {
        const named = (quark: GluonQuark) => (place: Place) =>
          place.quark.quark.installation === quark.quark.installation;
        host.search(typed, controller.signal, {
          asked: (quarks) => {
            setPlaces(quarks.map((quark) => ({ quark, state: "asking" })));
            setAnswered(typed);
          },
          found: (found) => {
            const answer = {
              ...found,
              gluons: found.gluons.filter((gluon) => gluonKey(gluon) !== leaveOut),
            };
            setPlaces((before) =>
              before.map((place) =>
                named(answer)(place) ? { quark: place.quark, state: "found", answer } : place,
              ),
            );
          },
          failed: (quark, problem) =>
            setPlaces((before) =>
              before.map((place) =>
                named(quark)(place) ? { quark: place.quark, state: "failed", problem } : place,
              ),
            ),
          off: setOff,
        });
      },
      asking.query ? SEARCH_PAUSE_MS : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [host, asking, leaveOut]);

  // In the hand its part is the sheet it is in, handle and all.
  const part = {
    get current() {
      return panel.current?.closest(".matter-sheets") ?? panel.current;
    },
  };
  usePopover([part], true, onClose);

  // The owner's default may omit an item already picked.
  // Keep it available to remove, once, until a search of words answers.
  const listed = places.map((place): Place => {
    if (answered || place.state !== "found") return place;
    const keys = new Set(place.answer.gluons.map(gluonKey));
    const selected = held.filter(
      (gluon) =>
        gluon.quark.installation === place.quark.quark.installation &&
        gluonKey(gluon) !== leaveOut &&
        !keys.has(gluonKey(gluon)),
    );
    return { ...place, answer: { ...place.answer, gluons: [...place.answer.gluons, ...selected] } };
  });
  const options = listed.flatMap((place) => (place.state === "found" ? place.answer.gluons : []));
  const showings = useGluonShowings(options);
  if (!host) return null;
  const heldKeys = new Set(held.map(gluonKey));
  const at = Math.min(active, Math.max(0, options.length - 1));
  const toggle = (gluon: GluonRef) => onToggle(gluon, !heldKeys.has(gluonKey(gluon)));
  const optionId = (gluon: GluonRef) => `${listId}-${options.indexOf(gluon)}`;
  const current = answered === query.trim() ? options[at] : undefined;
  // A quark with nothing to add isn't listed; when none has anything, one line says so.
  const empty = (place: Place) => place.state === "found" && place.answer.gluons.length === 0;
  const nothing = listed.length > 0 && listed.every(empty);

  return (
    <div className="matter-gluon-picker" ref={panel}>
      <SearchField
        label="Search"
        // The picker opens to be typed into, and Escape gives the focus back; in
        // the hand the keyboard would cover the list before anyone types.
        autoFocus={!pageInHand()}
        role="combobox"
        aria-expanded
        aria-controls={listId}
        {...(current ? { "aria-activedescendant": optionId(current) } : {})}
        value={query}
        onValue={(next) => {
          setAsking({ query: next });
          setActive(0);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            setActive((at + step + options.length) % Math.max(1, options.length));
          } else if (event.key === "Enter") {
            // Never the enclosing form's, as a message box's is.
            event.preventDefault();
            if (current) toggle(current);
          }
        }}
      />
      <div id={listId} role="listbox" aria-multiselectable aria-label="Gluons">
        {nothing && (
          <p className="matter-gluon-picker-line">
            {answered ? "Nothing matches" : "Nothing to add yet"}
          </p>
        )}
        {listed
          .filter((place) => !empty(place))
          .map((place) => (
            <fieldset
              key={place.quark.quark.installation}
              aria-label={place.quark.quark.title}
              className="matter-gluon-picker-group"
            >
              <div className="matter-gluon-picker-quark" aria-hidden="true">
                <QuarkIcon url={place.quark.icon} />
                {place.quark.quark.title}
              </div>
              {place.state === "asking" && (
                <p className="matter-gluon-picker-line" data-tone="waiting">
                  Looking…
                </p>
              )}
              {place.state === "failed" && (
                <p className="matter-gluon-picker-line" data-tone="danger">
                  {place.problem.message}
                </p>
              )}
              {place.state === "failed" && place.problem.guidance && (
                <p className="matter-gluon-picker-line">{place.problem.guidance}</p>
              )}
              {place.state === "found" &&
                place.answer.gluons.map((gluon) => (
                  <div
                    key={gluonKey(gluon)}
                    id={optionId(gluon)}
                    role="option"
                    tabIndex={-1}
                    aria-selected={heldKeys.has(gluonKey(gluon))}
                    data-active={current === gluon || undefined}
                    className="matter-gluon-option"
                    onPointerEnter={() => setActive(options.indexOf(gluon))}
                    onClick={() => toggle(gluon)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") toggle(gluon);
                    }}
                  >
                    <span className="matter-gluon-check" aria-hidden="true" />
                    <span className="matter-gluon-title">{gluon.title}</span>
                    <OptionStatus showing={showings.get(gluonKey(gluon))} />
                  </div>
                ))}
              {place.state === "found" && place.answer.more && (
                <p className="matter-gluon-picker-line">
                  More in {place.quark.quark.title}: type to narrow
                </p>
              )}
            </fieldset>
          ))}
      </div>
      {off.map((quark) => (
        <OffQuark
          key={quark.quark.installation}
          quark={quark}
          onOn={() => setAsking((before) => ({ ...before }))}
        />
      ))}
    </div>
  );
}

/** An item's line in its owner's words, quiet beside its title, once it says one. */
function OptionStatus({ showing }: { showing: GluonShowing | undefined }) {
  if (showing?.state !== "live" || !showing.status) return null;
  return <span className="matter-gluon-option-status">{showing.status}</span>;
}

/** A quark that offers gluons but is off: one line, and the way to search it. */
function OffQuark({ quark, onOn }: { quark: GluonQuark; onOn(): void }) {
  const host = useContext(GluonHostContext);
  const [turning, setTurning] = useState(false);
  if (!host) return null;
  return (
    <div className="matter-gluon-picker-off">
      <QuarkIcon url={quark.icon} />
      <span>{quark.quark.title} is off</span>
      <Button
        size="xs"
        variant="ghost"
        disabled={turning}
        onClick={() => {
          setTurning(true);
          // Turned on, the picker asks it; still off (Matter said why), Turn on is back.
          void host
            .turnOn(quark.quark)
            .then(onOn, () => {})
            .finally(() => setTurning(false));
        }}
      >
        {turning ? "Turning on…" : "Turn on"}
      </Button>
    </div>
  );
}
