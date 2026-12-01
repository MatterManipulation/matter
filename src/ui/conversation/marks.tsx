/** The conversation's small marks, shared by its parts. */

import { type RefObject, useContext, useEffect, useRef } from "react";
import { Icon, type IconName } from "../icons.tsx";
import { QuarkIcon } from "../QuarkIcon.tsx";
import { WorkingDots } from "../waiting.tsx";
import { AgentMark, AnswerOwner, ConversationHostContext } from "./host.ts";
import type { StepOwner } from "./tool-steps.ts";
import { clockTime, shortTookTime, tookTime } from "./turn-lines.ts";
import type { ConversationTool as ToolEntry } from "./types.ts";

/** Something is running: three dots that step a few times a second, and
 * stand still under reduced motion. Shown only while it runs. */
export function Working({ label = "Working" }: { label?: string }) {
  return <WorkingDots label={label} />;
}

const CHEVRONS = { up: "chevronUp", down: "chevronDown", right: "chevronRight" } as const;

/** A small chevron: down for a menu, right for a row that opens (it turns
 * when open), up or down for a step through a list. */
export function Chevron({ direction }: { direction: keyof typeof CHEVRONS }) {
  return <Icon name={CHEVRONS[direction]} className="matter-conversation conversation-chevron" />;
}

/** Matter's mark, in the theme's accent, where a conversation starts. */
export function Mark({ size }: { size: "medium" | "large" }) {
  return (
    <span className="matter-conversation conversation-mark" data-size={size} aria-hidden="true" />
  );
}

/** Matter's sign (`icons.tsx`), in the colour of what is about it: it marks
 * what Matter itself says, asks or does, wherever Matter signs something. */
export function MatterSign() {
  return <Icon name="matter" className="matter-conversation conversation-matter-sign" />;
}

/** How long something has run, a turn or a subagent, counted each second
 * without drawing the conversation again, and not at all while the window is
 * hidden: as a clock, `0:47`, or in `words`, `47s`, with no seconds past a
 * minute where they are `"short"`. */
export function Elapsed({ since, words = false }: { since: number; words?: boolean | "short" }) {
  const span = useRef<HTMLSpanElement>(null);
  const said = words === "short" ? shortTookTime : words ? tookTime : clockTime;
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const draw = () => {
      if (span.current) span.current.textContent = said(Date.now() - since);
    };
    const run = () => {
      clearInterval(timer);
      timer = undefined;
      if (document.hidden) return;
      draw();
      timer = setInterval(draw, 1000);
    };
    run();
    document.addEventListener("visibilitychange", run);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", run);
    };
  }, [since, said]);
  return (
    <span ref={span} className="conversation-elapsed">
      {said(Date.now() - since)}
    </span>
  );
}

/** A light's pass over words at work, a running step's or a working turn's:
 * sixteen steps of Matter's clock. */
export const PASS_TICKS = 16;

/** Steps `element` on Matter's clock while `period` is given: its
 * `--conversation-step` counts the ticks round that many, which its CSS turns
 * into motion, written to it alone so nothing draws again. Without the host's
 * clock, and while the person asks for reduced motion, it holds still and
 * leaves the clock; the clock itself stops while the window is hidden. */
export function useStep(element: RefObject<HTMLElement | null>, period: number | undefined) {
  const tick = useContext(ConversationHostContext)?.tick;
  useEffect(() => {
    const target = element.current;
    if (period === undefined || !target || !tick) return;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let stop: (() => void) | undefined;
    const rest = () => {
      stop?.();
      stop = undefined;
      target.style.removeProperty("--conversation-step");
    };
    const follow = () => {
      if (still?.matches) rest();
      else
        stop ??= tick((count) =>
          target.style.setProperty("--conversation-step", String(count % period)),
        );
    };
    follow();
    still?.addEventListener("change", follow);
    return () => {
      still?.removeEventListener("change", follow);
      rest();
    };
  }, [element, period, tick]);
}

/** A particle's turn round a sign: twelve steps of Matter's clock. */
const ORBIT = 12;

/** Who answers, as a sign by its name: Matter's sign for Matter's agent, its
 * own mark or its quark's icon for a quark's agent, and a dot in the author's
 * colour otherwise. While the answer works, a particle orbits it; at rest it is still. */
export function Sign({ working }: { working: boolean }) {
  const owner = useContext(AnswerOwner);
  const host = useContext(ConversationHostContext);
  const mark = useContext(AgentMark);
  const sign = useRef<HTMLSpanElement>(null);
  useStep(sign, working ? ORBIT : undefined);
  const icon = owner?.kind === "quark" ? host?.quarks?.icon(owner.installation) : undefined;
  return (
    <span
      ref={sign}
      className="matter-conversation conversation-sign"
      data-working={working ? "" : undefined}
      {...(working ? { role: "status", "aria-label": "Working" } : { "aria-hidden": true })}
    >
      {owner?.kind === "matter" ? (
        <MatterSign />
      ) : mark ? (
        <span className="conversation-sign-own">{mark}</span>
      ) : icon ? (
        <QuarkIcon url={icon} />
      ) : (
        <span className="conversation-sign-dot" />
      )}
      <i />
    </span>
  );
}

/** Each kind of step's glyph. */
const KIND_GLYPHS = {
  read: "read",
  edit: "edit",
  delete: "delete",
  move: "arrowRight",
  search: "search",
  execute: "execute",
  think: "think",
  fetch: "fetch",
  switch_mode: "switchMode",
  other: "tool",
} as const satisfies Record<NonNullable<ToolEntry["toolKind"]>, IconName>;

type Step = { owner: StepOwner; kind: ToolEntry["toolKind"] | undefined };

/** A step's sign: Matter's sign for Matter's tools, a quark's icon for its
 * own, and otherwise what kind of step it is. */
export function StepIcon({ owner, kind }: Step) {
  if (owner.kind === "matter") return <MatterSign />;
  if (owner.kind === "quark" && owner.icon) return <QuarkIcon url={owner.icon} />;
  return <Glyph kind={kind ?? "other"} />;
}

/** The faces of the small buttons on an answer and a code block. */
const ACTION_GLYPHS = {
  copy: "copy",
  copied: "check",
  quote: "quote",
  wrap: "wrap",
  run: "run",
  code: "code",
} as const satisfies Record<string, IconName>;

/** A small button's face, drawn in its text's colour. */
export function ActionIcon({ kind }: { kind: keyof typeof ACTION_GLYPHS }) {
  return (
    <Icon name={ACTION_GLYPHS[kind]} className="matter-conversation conversation-action-icon" />
  );
}

/** A kind of step's glyph, also the face of a button that does that: the
 * pencil of an edit is Edit's. */
export function Glyph({ kind }: { kind: NonNullable<ToolEntry["toolKind"]> }) {
  return <Icon name={KIND_GLYPHS[kind]} className="matter-conversation conversation-step-icon" />;
}
