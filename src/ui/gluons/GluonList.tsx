import { type DragEvent, useContext, useEffect, useRef, useState } from "react";
import { type GluonRef, gluonKey } from "../../sdk/gluons.ts";
import { Icon } from "../icons.tsx";
import { Button, ListState } from "../primitives.tsx";
import { QuarkScopeContext } from "../scope.tsx";
import { Tooltip } from "../Tooltip.tsx";
import { added, arranged, type GluonGroup, movedWithin, removed, restored } from "./arrange.ts";
import { droppedGluon, GLUON_DRAG, startGluonDrag } from "./dragging.ts";
import { GLUON_HINT, GluonPicker } from "./GluonPicker.tsx";
import { GluonQuarkIcon, HeldItemWays, useHeldItem } from "./held-item.tsx";
import { GluonHostContext, useGluonShowings } from "./host.ts";
import { useRemembered } from "./remembered.ts";
import type { GluonShowing } from "./showing.ts";

/** How long a removed gluon's Undo stays where its row was. */
export const UNDO_MS = 5_000;

export interface GluonListProps {
  /** What the holder holds, in its saved order. */
  held: readonly GluonRef[];
  /** The holder saves what the person changed: added, removed, reordered. */
  onChange(held: GluonRef[]): void;
  /** Names one holder's one list, so it holds the holder's id: what Matter
   * remembers of the list on this machine, a removed row's Undo among it, is
   * kept under this key, and a key shared by two holders shows one's Undo in
   * the other. */
  listKey: string;
  /** Its accessible name. */
  label: string;
  /** The item of this window's quark the list belongs to, when it is one:
   * its picker never offers it. */
  holder?: { kind: string; id: string };
}

/**
 * A holder's gluons, as Matter draws them in any window: each row with its
 * quark's icon, a quark's together, the ones needing the person first, each
 * folding open into its owner's live box. The holder keeps the references;
 * Matter keeps none, only which boxes were left open. Its rows reach 6px
 * past its edges, so their hover has room while their words line up with
 * what sits above the list: leave it that room where an edge clips.
 */
export function GluonList(props: GluonListProps) {
  // What a list keeps for itself (a removal's Undo, its open picker, the row
  // being dragged, its open boxes) is that list's alone: a view that goes on
  // to show another holder's list starts it anew, so nothing of one list can
  // be done to another.
  return <OneList key={props.listKey} {...props} />;
}

function OneList({ held, onChange, listKey, label, holder }: GluonListProps) {
  const host = useContext(GluonHostContext);
  const scope = useContext(QuarkScopeContext);
  const itself = holder && scope ? gluonKey({ quark: scope, ...holder }) : undefined;
  const showings = useGluonShowings(held);
  const memory = useRemembered(listKey);
  const [picking, setPicking] = useState(false);
  const [undo, setUndo] = useState<{ gluon: GluonRef; at: number } | undefined>();
  // The key of the row the person drags out of this list, which any gluon list or message box takes.
  const [dragging, setDragging] = useState<string | undefined>();
  // A gluon carried over the list: it shows where it will land.
  const [over, setOver] = useState(false);
  const adder = useRef<HTMLButtonElement>(null);
  const closing = useRef(false);
  const foot = useRef<HTMLDivElement>(null);
  // The picker opens under the list: once it closes, the focus it held goes
  // back to Add from a quark, unless a press away put it elsewhere.
  const refocus = useRef(false);
  // Opened, the picker grows the window, which scrolls it into view.
  useEffect(() => {
    if (picking) foot.current?.scrollIntoView?.({ block: "nearest" });
  }, [picking]);
  useEffect(() => {
    if (picking || !refocus.current) return;
    refocus.current = false;
    if (document.activeElement === document.body) adder.current?.focus();
  }, [picking]);
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(undefined), UNDO_MS);
    return () => clearTimeout(timer);
  }, [undo]);
  if (!host) return <ListState tone="muted">Gluons show inside Matter.</ListState>;

  const showingOf = (gluon: GluonRef): GluonShowing =>
    showings.get(gluonKey(gluon)) ?? { state: "opening" };
  const needsYou = (gluon: GluonRef) => {
    const showing = showingOf(gluon);
    return showing.state === "live" && showing.needsYou;
  };
  // What the person just removed stays drawn where it was, as its Undo.
  const drawn = undo ? restored(held, undo.gluon, undo.at) : held;
  const groups = arranged(drawn, needsYou);
  const remove = (gluon: GluonRef) => {
    const { held: next, at } = removed(held, gluon);
    setUndo({ gluon, at });
    onChange(next);
  };
  const dropOn = (event: DragEvent, target?: { group: GluonGroup; onto?: GluonRef }) => {
    setOver(false);
    const gluon = droppedGluon(event.dataTransfer);
    if (!gluon) return;
    event.preventDefault();
    setDragging(undefined);
    // The item the list belongs to is never one of its own, dropped or picked.
    if (gluonKey(gluon) === itself) return;
    const ownGroup = target?.group.owner.installation === gluon.quark.installation;
    const own = dragging === gluonKey(gluon);
    if (own && ownGroup && target?.onto) return onChange(movedWithin(held, gluon, target.onto));
    if (!held.some((each) => gluonKey(each) === gluonKey(gluon))) onChange(added(held, [gluon]));
  };

  return (
    <section
      className="matter-gluons"
      aria-label={label}
      data-over={over || undefined}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(GLUON_DRAG)) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => dropOn(event)}
    >
      <header className="matter-gluons-head">
        <h3 className="matter-gluons-heading">{label}</h3>
        <Tooltip label="Add from a quark">
          <Button
            ref={adder}
            aria-expanded={picking}
            icon={<Icon name="add" />}
            // A press on it while the picker is open closes the picker, as a
            // press away does, and doesn't open it again.
            onPointerDown={() => {
              closing.current = picking;
            }}
            onClick={() => {
              if (!closing.current) setPicking(true);
              closing.current = false;
            }}
          />
        </Tooltip>
      </header>
      {groups.map((group) => {
        const owner = group.owner.installation;
        return (
          <section
            key={owner}
            className="matter-gluon-group"
            aria-label={group.owner.title}
            onDrop={(event) => {
              event.stopPropagation();
              dropOn(event, { group });
            }}
          >
            <ul className="matter-gluon-rows">
              {group.gluons.map((gluon) => {
                const key = gluonKey(gluon);
                return undo && gluonKey(undo.gluon) === key ? (
                  <li key={key} className="matter-gluon-undo">
                    <span>Removed {gluon.title}</span>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        onChange(restored(held, gluon, undo.at));
                        setUndo(undefined);
                      }}
                    >
                      Undo
                    </Button>
                  </li>
                ) : (
                  <GluonRow
                    key={key}
                    gluon={gluon}
                    showing={showingOf(gluon)}
                    open={memory.open(key)}
                    onOpen={(open) => memory.setOpen(key, open)}
                    onRemove={() => remove(gluon)}
                    drag={{
                      dragging: dragging === key,
                      onDragStart: () => setDragging(key),
                      onDragEnd: () => setDragging(undefined),
                      onDrop: (event) => {
                        event.stopPropagation();
                        dropOn(event, { group, onto: gluon });
                      },
                    }}
                  />
                );
              })}
            </ul>
          </section>
        );
      })}
      {(!groups.length || picking) && (
        <div ref={foot} className="matter-gluons-foot">
          {picking ? (
            <GluonPicker
              held={held}
              leaveOut={itself}
              onToggle={(gluon, on) => (on ? onChange(added(held, [gluon])) : remove(gluon))}
              onClose={() => {
                refocus.current = true;
                setPicking(false);
              }}
            />
          ) : (
            <p className="matter-gluons-hint">{GLUON_HINT}</p>
          )}
        </div>
      )}
    </section>
  );
}

/** One gluon in a holder's list: its quark's icon and Matter's row in the
 * owner's words, the way to its owner's window and Remove at the row's end,
 * and the owner's box under it when open. */
function GluonRow({
  gluon,
  showing: heard,
  open,
  onOpen,
  onRemove,
  drag,
}: {
  gluon: GluonRef;
  showing: GluonShowing;
  open: boolean;
  onOpen(open: boolean): void;
  onRemove(): void;
  drag: {
    dragging: boolean;
    onDragStart(): void;
    onDragEnd(): void;
    onDrop(event: DragEvent): void;
  };
}) {
  const host = useContext(GluonHostContext);
  const item = useHeldItem(gluon, heard, open);
  if (!host) return null;
  const { showing, title, status, needsYou, drawable, shown } = item;
  return (
    <li
      className="matter-gluon"
      data-state={showing.state}
      data-needs-you={needsYou || undefined}
      data-dragging={drag.dragging || undefined}
      draggable
      onDragStart={(event) => {
        startGluonDrag(event.dataTransfer, gluon);
        drag.onDragStart();
      }}
      onDragEnd={drag.onDragEnd}
      onDrop={drag.onDrop}
    >
      <div className="matter-gluon-row">
        <button
          type="button"
          className="matter-gluon-main"
          aria-expanded={drawable || shown ? shown : undefined}
          // Not disabled: closing a box kept for a gone item leaves the focus here.
          aria-disabled={(!drawable && !shown) || undefined}
          onClick={() => {
            if (drawable || shown) onOpen(!open);
          }}
        >
          {needsYou && <span className="matter-gluon-mark" role="img" aria-label="Needs you" />}
          {!needsYou && <GluonQuarkIcon quark={gluon.quark} />}
          <span className="matter-gluon-title">{title}</span>
          <span className="matter-gluon-status">{status}</span>
        </button>
        {drawable && (
          <Tooltip label={`Open in ${gluon.quark.title}`}>
            <button
              type="button"
              className="matter-gluon-tool"
              aria-label={`Open ${title} in ${gluon.quark.title}`}
              onClick={() => host.open(gluon)}
            >
              <Icon name="ownWindow" />
            </button>
          </Tooltip>
        )}
        <Tooltip label="Remove">
          <button
            type="button"
            className="matter-gluon-tool"
            aria-label={`Remove ${title}`}
            onClick={onRemove}
          >
            <Icon name="close" />
          </button>
        </Tooltip>
      </div>
      <HeldItemWays gluon={gluon} item={item} />
      {/* The owner's box under its row, which names it and opens its window. */}
      {shown && (
        <div className="matter-gluon-box">
          <host.Box gluon={gluon} />
        </div>
      )}
    </li>
  );
}
