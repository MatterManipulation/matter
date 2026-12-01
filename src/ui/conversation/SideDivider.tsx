import { type PointerEvent as ReactPointerEvent, useState } from "react";

/** The side panel's share of the width at first, and after a double-click. */
const DEFAULT_SIDE_SHARE = 0.4;
const MIN_SHARE = 0.2;
const MAX_SHARE = 0.7;
const KEY = "matter:ui:side-share:v1";

const clampShare = (share: number) => Math.min(MAX_SHARE, Math.max(MIN_SHARE, share));

/** The share the person last gave the side panel, one for every conversation,
 * as T3 Code keeps one width for its panel. */
export function readSideShare(storage: Storage | undefined = globalThis.localStorage): number {
  try {
    const stored = Number(storage?.getItem(KEY));
    return stored >= MIN_SHARE && stored <= MAX_SHARE ? stored : DEFAULT_SIDE_SHARE;
  } catch {
    return DEFAULT_SIDE_SHARE;
  }
}

function keepSideShare(share: number, storage: Storage | undefined = globalThis.localStorage) {
  try {
    storage?.setItem(KEY, String(share));
  } catch {
    // Storage refused: the width holds until the window closes.
  }
}

/** Arrow keys move the divider, and which way the panel grows. */
const KEYS: Partial<Record<string, -1 | 1>> = { ArrowLeft: 1, ArrowRight: -1 };

/**
 * The edge between a conversation and what sits beside it: dragged, the
 * panel takes the width left of the pointer's distance from the right edge;
 * a double-click or Home gives back the first split; the arrows move it.
 */
export function SideDivider({ share, onShare }: { share: number; onShare(share: number): void }) {
  const [dragging, setDragging] = useState(false);
  const settle = (next: number, keep: boolean) => {
    const clamped = clampShare(next);
    onShare(clamped);
    if (keep) keepSideShare(clamped);
  };
  const at = (event: ReactPointerEvent<HTMLHRElement>) => {
    const frame = event.currentTarget.parentElement?.getBoundingClientRect();
    return frame && frame.width > 0 ? (frame.right - event.clientX) / frame.width : share;
  };
  const release = () => {
    if (!dragging) return;
    setDragging(false);
    keepSideShare(share);
  };
  return (
    <>
      {dragging && <div className="conversation-side-shield" />}
      <hr
        className="conversation-side-divider"
        data-dragging={dragging ? true : undefined}
        tabIndex={0}
        aria-label="Resize the side panel"
        aria-orientation="vertical"
        aria-valuemin={Math.round(MIN_SHARE * 100)}
        aria-valuemax={Math.round(MAX_SHARE * 100)}
        aria-valuenow={Math.round(share * 100)}
        title="Drag to resize · Double-click to reset · ← →"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragging(true);
        }}
        onPointerMove={(event) => {
          if (dragging) settle(at(event), false);
        }}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
        onDoubleClick={() => settle(DEFAULT_SIDE_SHARE, true)}
        onKeyDown={(event) => {
          const way = Object.hasOwn(KEYS, event.key) ? KEYS[event.key] : undefined;
          if (!way && event.key !== "Home") return;
          event.preventDefault();
          settle(way ? share + way * (event.shiftKey ? 0.1 : 0.02) : DEFAULT_SIDE_SHARE, true);
        }}
      />
    </>
  );
}
