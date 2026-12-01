// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/TimelineMinimap.tsx

import {
  type Dispatch,
  type MouseEvent,
  memo,
  type SetStateAction,
  useEffect,
  useId,
  useRef,
  useState,
  type WheelEvent,
} from "react";
import { Tooltip } from "../Tooltip.tsx";
import { Chevron } from "./marks.tsx";
import { RAIL_LEAST, railHeight, railIndexAt, railSwell, railTop } from "./rail.ts";

/** A tick on the rail: one of the person's messages, how its answer starts,
 * and whether some of its turn is on screen. */
export interface RailMark {
  key: string;
  question: string;
  answer: string | undefined;
  shown: boolean;
}

/** Calls `then` once the mouse's buttons are all up. A release outside the
 * window can skip `mouseup`, so the next move with none pressed counts too. */
function onReleased(then: () => void): () => void {
  const check = (event: globalThis.MouseEvent) => {
    if (event.buttons !== 0) return;
    stop();
    then();
  };
  const stop = () => {
    window.removeEventListener("mouseup", check);
    window.removeEventListener("mousemove", check);
  };
  window.addEventListener("mouseup", check);
  window.addEventListener("mousemove", check);
  return stop;
}

/**
 * A run of ticks beside the conversation, one for each of the person's
 * messages at an even pitch, the ones whose turn is on screen brighter. The
 * pointer swells the ticks near it and shows the nearest's message with how
 * its answer starts; a press, or a release after dragging along it, goes
 * there, and the wheel scrolls the conversation. The keyboard reaches it at
 * one stop: the arrows, Home and End pick a message, Enter goes to it.
 */
export function ConversationRail({
  marks,
  current,
  onGo,
  onWheel,
}: RailProps & { marks: readonly RailMark[] }) {
  const [active, setActive] = useState<number>();
  return (
    <RailDrawing
      marks={marks}
      current={current}
      onGo={onGo}
      onWheel={onWheel}
      active={active}
      setActive={setActive}
      answer={active === undefined ? undefined : marks[active]?.answer}
    />
  );
}

type Tick = Omit<RailMark, "answer">;
interface RailProps {
  marks: readonly Tick[];
  /** The message the person is at, which the arrows above and below step from. */
  current: number | undefined;
  onGo(key: string): void;
  /** A wheel over the rail, which lies over the conversation's edge. */
  onWheel(event: WheelEvent<HTMLElement>): void;
}

// Answers for closed cards do not change the drawing. The controller keeps
// them fresh so pointing at a tick always opens its latest first lines.
function Rail({
  marks,
  current,
  onGo,
  onWheel,
  active,
  setActive,
  answer,
}: RailProps & {
  active: number | undefined;
  setActive: Dispatch<SetStateAction<number | undefined>>;
  answer: string | undefined;
}) {
  /** A press began on the rail, so moving with it held picks along it. */
  const pressed = useRef(false);
  /** A drag from elsewhere, a selection, crosses the rail: it lets it through. */
  const [passing, setPassing] = useState(false);
  const releases = useRef(new Set<() => void>());
  useEffect(() => {
    const held = releases.current;
    return () => {
      for (const stop of held) stop();
    };
  }, []);
  const card = useId();
  const whenReleased = (then: () => void) => {
    const stop = onReleased(() => {
      releases.current.delete(stop);
      then();
    });
    releases.current.add(stop);
  };
  if (marks.length < RAIL_LEAST) return null;
  const count = marks.length;
  const picked = active !== undefined && active < count ? active : undefined;
  const peek = picked === undefined ? undefined : marks[picked];
  const at = current !== undefined && current < count ? current : undefined;
  const previous = at === undefined ? undefined : marks[at - 1];
  const next = at === undefined ? undefined : marks[at + 1];
  const indexAt = (event: MouseEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return railIndexAt(count, box.top, box.height, event.clientY);
  };
  const step = (to: number) => setActive(Math.max(0, Math.min(count - 1, to)));
  return (
    <nav
      className="matter-conversation conversation-rail"
      aria-label="Messages"
      onWheel={onWheel}
      // Only the run takes the pointer, so these are the run's.
      onMouseDown={() => {
        if (pressed.current) return;
        pressed.current = true;
        whenReleased(() => {
          pressed.current = false;
        });
      }}
      onMouseMove={(event) => {
        if (event.buttons === 0 || pressed.current || passing) return;
        setPassing(true);
        whenReleased(() => setPassing(false));
      }}
      onMouseLeave={() => setActive(undefined)}
    >
      <div
        className="conversation-rail-run"
        data-open={peek ? "" : undefined}
        data-passing={passing || undefined}
        style={{ height: railHeight(count) }}
      >
        <RailStep to={previous} direction="up" onGo={onGo} onPoint={() => setActive(undefined)} />
        <button
          type="button"
          className="conversation-rail-ticks"
          aria-label={peek ? `Go to message: ${peek.question}` : "Go to message"}
          aria-describedby={peek ? card : undefined}
          onFocus={() => setActive((now) => now ?? at ?? 0)}
          onBlur={() => setActive(undefined)}
          onMouseDown={(event) => event.preventDefault()}
          onMouseMove={(event) => {
            if (event.buttons !== 0 && !pressed.current) return;
            setActive(indexAt(event));
          }}
          onClick={(event) => {
            const mark = marks[indexAt(event)];
            if (mark) onGo(mark.key);
            event.currentTarget.blur();
          }}
          onKeyDown={(event) => {
            const base = picked ?? at ?? 0;
            if (event.key === "ArrowDown") step(base + 1);
            else if (event.key === "ArrowUp") step(base - 1);
            else if (event.key === "Home") step(0);
            else if (event.key === "End") step(count - 1);
            else if ((event.key === "Enter" || event.key === " ") && peek) onGo(peek.key);
            else return;
            event.preventDefault();
          }}
        >
          {marks.map((mark, index) => (
            <span
              key={mark.key}
              aria-hidden="true"
              className="conversation-rail-tick"
              data-shown={mark.shown || undefined}
              data-near={index === picked || undefined}
              style={{
                top: `${railTop(index, count)}%`,
                scale: `${railSwell(picked === undefined ? undefined : Math.abs(index - picked))} 1`,
              }}
            />
          ))}
        </button>
        {peek && picked !== undefined && (
          <div
            id={card}
            role="tooltip"
            className="conversation-rail-card"
            style={{
              top: `${railTop(picked, count)}%`,
              translate: `0 ${picked === 0 ? "0%" : picked === count - 1 ? "-100%" : "-50%"}`,
            }}
          >
            <p>{peek.question}</p>
            {answer && <p>{answer}</p>}
          </div>
        )}
        <RailStep to={next} direction="down" onGo={onGo} onPoint={() => setActive(undefined)} />
      </div>
    </nav>
  );
}

const RailDrawing = memo(
  Rail,
  (a, b) =>
    sameRail(a, b) &&
    a.active === b.active &&
    a.answer === b.answer &&
    a.setActive === b.setActive &&
    a.onGo === b.onGo &&
    a.onWheel === b.onWheel,
);

/** The arrow above the run or below it, to the message before or after the one the person is at. */
function RailStep({
  to,
  direction,
  onGo,
  onPoint,
}: {
  to: Tick | undefined;
  direction: "up" | "down";
  onGo(key: string): void;
  /** The pointer came onto it, off the ticks. */
  onPoint(): void;
}) {
  const label = direction === "up" ? "Previous message" : "Next message";
  return (
    <Tooltip label={label}>
      <button
        type="button"
        className="conversation-rail-step"
        data-direction={direction}
        aria-label={label}
        disabled={!to}
        onMouseEnter={onPoint}
        onClick={() => to && onGo(to.key)}
      >
        <Chevron direction={direction} />
      </button>
    </Tooltip>
  );
}

/** Whether two readings of the rail draw the same. */
function sameRail(a: RailProps, b: RailProps): boolean {
  return (
    a.current === b.current &&
    a.marks.length === b.marks.length &&
    a.marks.every((mark, index) => {
      const other = b.marks[index];
      return (
        other !== undefined &&
        mark.key === other.key &&
        mark.question === other.question &&
        mark.shown === other.shown
      );
    })
  );
}
