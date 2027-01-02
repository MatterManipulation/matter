// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/TimelineWorkGroupRows.tsx

import type { Dispatch, RefObject, SetStateAction } from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Row } from "./flow-types.ts";
import { glideStep, sentMessageLead } from "./glide.ts";
import type {
  ConversationActivity,
  ConversationPlace,
  ConversationTranscriptProps,
} from "./Transcript.tsx";
import { laidOutTop, movedOn, onDevicePixel } from "./transcript-geometry.ts";
import type { JournalMessage } from "./types.ts";
import { useSelectionQuote } from "./use-selection-quote.ts";
import { useSentMessagePlace } from "./use-sent-message-place.ts";

/** Whether following moves the view at once rather than gliding: out of
 * sight, or with less motion asked for. */
const still = (element: HTMLElement) =>
  document.hidden ||
  element.clientHeight === 0 ||
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches !== false;

/** How far apart, in CSS pixels, the view's move and the content's change in
 * height can be and still be one move of layout's: the content's height is
 * read in whole pixels, and the view's place rounded to a device pixel. */
const LAYOUT_ROUNDING = 1;

export function useFollowing({
  spot,
  rows,
  queued,
  messages,
  sent,
  active,
  boxRests,
  onFollowing,
  first,
  setFirst,
  from,
  calm,
  onQuote,
  name,
}: {
  spot: ConversationPlace;
  rows: readonly Row[];
  queued: readonly JournalMessage[];
  messages: readonly JournalMessage[];
  sent: number;
  active: ConversationActivity | undefined;
  /** The message box rests as one line. */
  boxRests: boolean;
  onFollowing: ConversationTranscriptProps["onFollowing"];
  first: string | undefined;
  setFirst: Dispatch<SetStateAction<string | undefined>>;
  from: number;
  calm: RefObject<boolean>;
  onQuote: ConversationTranscriptProps["onQuote"];
  name: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  /** What the conversation draws, the room under it aside. */
  const content = useRef<HTMLDivElement>(null);
  /** Room under the newest turn, so a message just sent can sit at its place. */
  const room = useRef<HTMLDivElement>(null);
  /** Room for the message box where it floats over the conversation's end. */
  const dockSpace = useRef<HTMLDivElement>(null);
  /** Whether the view follows the end; otherwise it is where the person
   * scrolled to, or where they left it last: a row it draws, a message of
   * theirs still waiting among them. */
  const following = useRef(
    !spot.scroll ||
      (!rows.some((row) => row.key === spot.scroll?.row) &&
        !queued.some((message) => message.id === spot.scroll?.row)),
  );
  /** The view is away from the end, which "Scroll to end" takes it back to. */
  const [away, setAway] = useState(!following.current);
  /** Where the person left it, until it is put back there as it is first drawn. */
  const left = useRef(spot.scroll);
  /** Where Matter's own last move put the view, until the scroll event it
   * causes: that one event is Matter's, and any other is the person's or the
   * browser's, which reports both alike and Matter's later. */
  const placed = useRef<number>(undefined);
  /** Where the view was when it last scrolled. */
  const seen = useRef(0);
  /** Where the person's finger last touched the conversation, as it moves. */
  const touched = useRef<number>(undefined);
  /** A row Matter put in view for the person, and how far below the view's
   * top: it stays there as rows above it are drawn or change size, until the
   * person scrolls. The browser's own anchoring misses what changes in the
   * frame Matter scrolled in, and never anchors at the very top. */
  const kept = useRef<{ row: HTMLElement; at: number }>(undefined);
  /** Where following takes the view: the end, or the message just sent at its place. */
  const aim = useRef<number>(undefined);
  /** The view's glide toward `aim`, while one is under way: where it is, how
   * fast it moves, the furthest it trails, where it last put the view and how
   * tall the content was then, and the frame it next moves in. */
  const glide = useRef<{
    at: number;
    speed: number;
    most: number;
    wrote: number;
    height: number;
    time?: number;
    frame?: number;
  }>(undefined);
  /** Following next goes to the end at once rather than gliding: as it
   * starts, or as the conversation comes into sight. */
  const leap = useRef(true);
  /** A message was just sent: the view glides it to its place from as far as a
   * window away, where following the end trails by a third of one at most. */
  const sending = useRef(false);
  /** The person presses in the conversation: following waits until they let go. */
  const pressed = useRef(false);
  /** The room for the message box over the conversation's end, as last laid out. */
  const dockWas = useRef<number>(undefined);
  /** The view's size as last held, and whether it changed in this frame: what
   * the box's room does then is the new layout's, and where a row was in the
   * old one says nothing (a phone turned on its side). */
  const size = useRef<{ width: number; height: number }>(undefined);
  const relaid = useRef(false);
  /** The subagents' strip over the box, as that room was last laid out: it
   * changes a moment before the room does. */
  const stripWas = useRef(0);
  /** Whether the message box rested as that room was last laid out. */
  const restedWas = useRef(boxRests);
  /** The last row as what floats over the box shrank or went (a card
   * answered) while the view follows, and how far below the view's top it
   * was: the room under the newest turn keeps it there until the view moves
   * on from it (`hold`). */
  const keptRow = useRef<{ row: HTMLElement; at: number }>(undefined);
  /** How far the room under the newest turn runs past the place it keeps
   * the view: its spare pixel, and what rounding up to a whole one added. */
  const spare = useRef(0);
  /** Whether the view glides now, Matter moving it a little each frame. */
  const gliding = useCallback(() => glide.current !== undefined, []);
  /** What reads the view once a glide has come to rest, which the
   * conversation sets: its last frames may move it less than a device pixel,
   * and then no scroll event says where it stopped. */
  const glided = useRef<() => void>(undefined);
  /** Stops the glide where the view is: the person took it, or it no longer follows. */
  const halt = useCallback(() => {
    if (glide.current?.frame !== undefined) cancelAnimationFrame(glide.current.frame);
    glide.current = undefined;
  }, []);
  /** Moves the view as Matter, so the scroll event it causes reads as Matter's. */
  const place = useCallback((element: HTMLElement, top: number) => {
    const before = element.scrollTop;
    // On a whole device pixel, and not at all where the view already is:
    // a fraction left to the browser lands a device pixel either side.
    const at = onDevicePixel(top, window.devicePixelRatio);
    if (at === onDevicePixel(before, window.devicePixelRatio)) return;
    element.scrollTop = at;
    if (element.scrollTop !== before) placed.current = element.scrollTop;
  }, []);
  const setFollowing = useCallback(
    (now: boolean) => {
      if (now !== following.current) {
        onFollowing?.(now);
        if (now) leap.current = true;
        else halt();
      }
      following.current = now;
      const element = scroller.current;
      setAway(
        !now && !!element && element.scrollHeight - element.clientHeight - element.scrollTop > 2,
      );
      if (now) {
        spot.scroll = undefined;
        spot.changed?.();
      }
    },
    [halt, onFollowing, spot],
  );
  /** The person takes the view, by wheel, touch, key or press: the glide
   * stops at once and what Matter held in place is theirs again. Only their
   * own scrolling leaves the end: up, as `up` says, where the view can go up. */
  const take = useCallback(
    (up: boolean) => {
      halt();
      kept.current = undefined;
      if (up && (scroller.current?.scrollTop ?? 0) > 0) setFollowing(false);
    },
    [halt, setFollowing],
  );
  // A wheel over a page, which names no direction and may scroll only the
  // page: the person is reading it, so the view leaves the end and what is
  // drawn holds still, with no scroll event to say so.
  const drawnFirst = rows[from]?.key;
  const wheelInFrame = useCallback(() => {
    take(false);
    setFollowing(false);
    setFirst((held) => held ?? drawnFirst);
  }, [setFollowing, take, setFirst, drawnFirst]);
  const { picked, setPicked, pick } = useSelectionQuote({
    scroller,
    onQuote,
    name,
    following,
    setFollowing,
    first,
    setFirst,
    rows,
    from,
  });
  /** One frame of the glide. Moved since by anyone else, the person or the
   * browser holding its end, the view stays where they put it, and the scroll
   * event says whether it still follows. */
  const step = useCallback(
    (time: number) => {
      const element = scroller.current;
      const current = glide.current;
      const end = aim.current;
      if (!element || !current || end === undefined) return;
      current.frame = undefined;
      if (element.scrollTop !== current.wrote) {
        glide.current = undefined;
        return;
      }
      const seconds =
        current.time === undefined ? 1 / 60 : Math.min(0.05, (time - current.time) / 1000);
      current.time = time;
      const next = still(element)
        ? { offset: 0, speed: 0 }
        : glideStep(current.at - end, current.speed, seconds, current.most);
      current.at = end + next.offset;
      current.speed = next.speed;
      const done = Math.abs(next.offset) < 0.5 && Math.abs(next.speed) < 10;
      place(element, done ? end : current.at);
      current.wrote = element.scrollTop;
      current.height = element.scrollHeight;
      if (!done) current.frame = requestAnimationFrame(step);
      else {
        glide.current = undefined;
        glided.current?.();
      }
    },
    [place],
  );
  /** Takes the view to the end it follows, or to `top`, where the message
   * just sent sits, its room laid out under it first. As a message sent goes
   * to its place, or the end moves under streaming words or a picture coming
   * in, the view glides there; it goes at once as following starts, out of
   * sight, or with motion reduced. While the person presses in the
   * conversation, it waits for them to let go. */
  const follow = useCallback(
    (element: HTMLElement, top: number | undefined) => {
      aim.current = top ?? element.scrollHeight - element.clientHeight;
      if (pressed.current) return;
      const most = sending.current ? element.clientHeight : element.clientHeight / 3;
      sending.current = false;
      if (leap.current || still(element)) {
        leap.current = false;
        halt();
        place(element, top ?? element.scrollHeight);
        return;
      }
      // Moved under the glide by layout, rows above coming into view at their
      // own size (`content-visibility`) as the browser keeps what shows in
      // place, or holding the end as the content got shorter: the position
      // and the content's height changed by the same amount, and the glide
      // goes on from there rather than stopping short. Any other move it did
      // not write (the scrollbar's thumb, a key) stops it (`step`).
      const current = glide.current;
      if (current) {
        const moved = element.scrollTop - current.wrote;
        const grew = element.scrollHeight - current.height;
        if (moved !== 0 && grew !== 0 && Math.abs(moved - grew) <= LAYOUT_ROUNDING) {
          current.at += moved;
          current.wrote = element.scrollTop;
        }
        current.height = element.scrollHeight;
      }
      glide.current ??= {
        at: element.scrollTop,
        speed: 0,
        most,
        wrote: element.scrollTop,
        height: element.scrollHeight,
      };
      glide.current.most = Math.max(glide.current.most, most);
      glide.current.frame ??= requestAnimationFrame(step);
    },
    [halt, place, step],
  );
  const { pinned } = useSentMessagePlace({
    scroller,
    rows,
    queued,
    messages,
    sent,
    active,
    following,
    setFollowing,
    leap,
    sending,
  });
  /** Keeps the view where Matter holds it. The room under the newest turn is
   * what lets the message just sent reach its place, about halfway down
   * (`sentMessageLead`), so the earlier talk stays above it: it shrinks as the
   * answer grows and grows back as a fold under the message closes, and nothing
   * in view moves either way. Following, the view is at the end, the room's
   * included: the message holds its place until the answer reaches the window's
   * bottom. In a conversation too short to scroll, it sits where it is.
   * Following, as what floats over the box shrinks or goes (a card
   * answered), the room keeps the last row where it is on screen (`keptRow`)
   * and the next words fill it; the box itself closing to its line (a compact
   * page), or the subagents' list folding or shrinking, leaves none, and the
   * view stays at the end. Where the person scrolled to, it leaves alone. */
  const hold = useCallback(() => {
    const element = scroller.current;
    const space = room.current;
    if (!element || !space) return;
    // A hidden dock measures zero too. It has not collapsed: retaining a row
    // against that layout would turn the old scroll offset into empty room.
    if (element.clientHeight === 0) {
      halt();
      leap.current = true;
      calm.current = true;
      return;
    }
    const { clientWidth: width, clientHeight: height } = element;
    if (size.current && (size.current.width !== width || size.current.height !== height)) {
      keptRow.current = undefined;
      relaid.current = true;
      requestAnimationFrame(() => {
        relaid.current = false;
      });
    }
    size.current = { width, height };
    // Laid out anew, the end is at once where it was, above the box.
    if (relaid.current && following.current) leap.current = true;
    const dock = dockSpace.current?.offsetHeight ?? 0;
    const shrank = !relaid.current && dockWas.current !== undefined && dock < dockWas.current;
    // The subagents' strip over the box, its list folded or shorter.
    const strip =
      element
        .closest(".conversation")
        ?.querySelector<HTMLElement>(":scope > .conversation-dock > .conversation-now")
        ?.offsetHeight ?? 0;
    const stripShrank = strip < stripWas.current;
    if (dock !== dockWas.current) stripWas.current = strip;
    // The person's own box closing to its line, or the strip's list, leaves
    // no room behind it.
    const closed = shrank && ((boxRests && !restedWas.current) || stripShrank);
    if (!boxRests || dock !== dockWas.current) restedWas.current = boxRests;
    dockWas.current = dock;
    if (!following.current || closed) keptRow.current = undefined;
    else if (shrank && !keptRow.current) {
      const rows = content.current?.querySelectorAll<HTMLElement>(":scope > [data-row]");
      const row = rows?.[rows.length - 1];
      // `seen` is still where the view was before the browser moved it for
      // the room that shrank: that move's scroll event comes later.
      if (row) keptRow.current = { row, at: laidOutTop(row, element) - seen.current };
    }
    // Where the view keeps that row, as rows above it change size too.
    let held = keptRow.current?.row.isConnected
      ? laidOutTop(keptRow.current.row, element) - keptRow.current.at
      : undefined;
    // Moved on past it, as the view follows new words, and drawn there (its
    // scroll event came): nothing to keep. A move made in this frame, before
    // what came gives way to something shorter, still keeps it.
    if (held !== undefined && movedOn(element.scrollTop, seen.current, held, spare.current))
      held = undefined;
    if (held === undefined) keptRow.current = undefined;
    const message =
      pinned.current === undefined
        ? null
        : element.querySelector<HTMLElement>(`[data-row="${CSS.escape(pinned.current)}"]`);
    const top = message
      ? Math.max(
          0,
          laidOutTop(message, element) -
            sentMessageLead(element.clientHeight, message.offsetHeight),
        )
      : 0;
    // Drawn after the room: the conversation's padding.
    const after = element.scrollHeight - space.offsetTop - space.offsetHeight;
    /** The room that keeps the view's top at `at` reachable. */
    const reaching = (at: number) =>
      Math.max(0, at + element.clientHeight - after - space.offsetTop);
    const placing = message ? reaching(top) : 0;
    // Answered past the window's height, the message needs none again; one
    // not drawn for now, as it passes between waiting and taken, keeps its
    // place for when it is.
    if (message && placing === 0) pinned.current = undefined;
    // Kept until the view moves on, though new words fill it: what came may
    // give way to something shorter before the view has followed it.
    const keeping = held === undefined ? 0 : reaching(held);
    const needed = Math.max(placing, keeping);
    // Made of whole-pixel measures, the room can fall a fraction short of
    // where it keeps the view, which then lands a device pixel off at a
    // scale above 1; a pixel more, and the view goes to that place, not to
    // the room's end. That spare room releases nothing (`movedOn`).
    const laid = needed > 0 ? Math.ceil(needed) + 1 : 0;
    space.style.height = `${laid}px`;
    spare.current = keeping > 0 && keeping >= placing ? laid - keeping : 0;
    const leftBehind =
      !following.current && element.scrollHeight - element.clientHeight - element.scrollTop > 2;
    if (away !== leftBehind) setAway(leftBehind);
    if (following.current) {
      kept.current = undefined;
      // Put back at once, before the frame is drawn, where what shrank moved it.
      if (keeping > placing && held !== undefined) place(element, held);
      follow(
        element,
        placing > 0 && placing >= keeping
          ? top
          : keeping > 0 && held !== undefined
            ? held
            : undefined,
      );
    } else if (kept.current) {
      // Its row drawn anew, as one whose start was read, its record is still where it is kept.
      const { row, at } = kept.current;
      const { entry } = row.dataset;
      const now =
        row.isConnected || entry === undefined
          ? row
          : element.querySelector<HTMLElement>(`[data-entry="${CSS.escape(entry)}"]`);
      if (!now?.isConnected) return;
      kept.current = { row: now, at };
      place(element, laidOutTop(now, element) - at);
    }
  }, [follow, place, pinned, away, boxRests, halt, calm]);
  /** Holds `row` where it now is on screen, as `kept` says. */
  const keep = (element: HTMLElement, row: HTMLElement) => {
    kept.current = { row, at: laidOutTop(row, element) - element.scrollTop };
  };
  // Opened where the person left it: the row that was at the view's top goes
  // back there, held as what is around it is laid out, until they scroll.
  useLayoutEffect(() => {
    const element = scroller.current;
    const at = left.current;
    left.current = undefined;
    const row = at && element?.querySelector<HTMLElement>(`[data-row="${CSS.escape(at.row)}"]`);
    if (!element || !at || !row) return;
    place(element, laidOutTop(row, element) + at.above);
    kept.current = { row, at: -at.above };
  }, [place]);
  // Whatever changes the conversation's size or its window's, a fold opened
  // or closed, an image or a quark's box drawn, the window resized, the
  // message box floating over its end grown, the view holds as it does for a
  // new word. Observed before the first paint, so rows there before appear as
  // they are from the first frame.
  useLayoutEffect(() => {
    const element = scroller.current;
    const inner = content.current;
    const docked = dockSpace.current;
    if (!element || !inner || typeof ResizeObserver === "undefined") return;
    const resized = new ResizeObserver(() => {
      if (element.clientHeight > 0 && calm.current) {
        calm.current = false;
        // The rows' entrance is conversation.css's `conversation-enter`.
        for (const animation of inner.getAnimations({ subtree: true }))
          if (animation instanceof CSSAnimation && animation.animationName === "conversation-enter")
            animation.finish();
      }
      hold();
    });
    resized.observe(element);
    resized.observe(inner);
    if (docked) resized.observe(docked);
    return () => resized.disconnect();
  }, [hold, calm]);
  // The glide is this view's own: it ends with it, stops as the person takes
  // the view with a key, and settles at once as the window hides or the
  // person asks for less motion. A key reaches the conversation from inside
  // it, or from the page once the conversation was clicked last.
  useEffect(() => {
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const settle = () => {
      if (!glide.current) return;
      halt();
      hold();
    };
    const key = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target === document.body ||
        (target instanceof Node && scroller.current?.contains(target))
      ) {
        if (
          event.key === "End" &&
          !following.current &&
          !(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) &&
          // Clicked last beside the conversation, End is that pane's.
          (target !== document.body ||
            !document.getSelection()?.anchorNode ||
            scroller.current?.contains(document.getSelection()?.anchorNode ?? null)) &&
          !(target instanceof HTMLElement && target.matches("input,textarea,[contenteditable]"))
        ) {
          event.preventDefault();
          setFollowing(true);
          setFirst(undefined);
          return;
        }
        take(
          ["PageUp", "ArrowUp", "Home"].includes(event.key) ||
            (event.key === " " && event.shiftKey),
        );
      }
    };
    document.addEventListener("visibilitychange", settle);
    motion?.addEventListener("change", settle);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("visibilitychange", settle);
      motion?.removeEventListener("change", settle);
      document.removeEventListener("keydown", key);
      halt();
    };
  }, [halt, hold, take, setFollowing, setFirst]);
  // Let go, the view follows again from where it waited.
  useEffect(() => {
    const release = () => {
      if (!pressed.current) return;
      pressed.current = false;
      hold();
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, [hold]);
  useLayoutEffect(hold);
  /** How much of the conversation is in view: what the box leaves of it. */
  const inView = useCallback(
    () => (scroller.current?.clientHeight ?? 0) - (dockSpace.current?.offsetHeight ?? 0),
    [],
  );
  /** The part of it that is read whole: on a compact page not what its fades,
   * "Scroll to end" and Find take of it (`scroll-padding`, compact.css). */
  const inInk = useCallback(() => {
    const element = scroller.current;
    const { scrollPaddingTop = "", scrollPaddingBottom = "" } = element
      ? getComputedStyle(element)
      : {};
    const under = Number.parseFloat(scrollPaddingBottom);
    return {
      top: Number.parseFloat(scrollPaddingTop) || 24,
      bottom: under ? (element?.clientHeight ?? 0) - under : inView() - 24,
    };
  }, [inView]);
  return {
    gliding,
    glided,
    scroller,
    content,
    room,
    dockSpace,
    inView,
    inInk,
    following,
    away,
    touched,
    pressed,
    placed,
    seen,
    kept,
    place,
    setFollowing,
    take,
    keep,
    wheelInFrame,
    picked,
    setPicked,
    pick,
  };
}
