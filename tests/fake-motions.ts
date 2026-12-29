// Web animations in jsdom, which has none: each `animate` of the page's kept
// as it was asked, played and ended by the test.
import { onTestFinished } from "vitest";

interface Asked {
  readonly element: Element;
  readonly from: Record<string, string>;
  readonly to: Record<string, string>;
  readonly duration: number;
  readonly easing: string;
}

export interface FakeMotions {
  /** The motion running on `element`. */
  of(element: Element | null): Asked | undefined;
  all(): readonly Asked[];
  /** Every running motion at `progress`, its easing taken in. */
  play(progress: number): void;
  finish(): void;
}

export function fakeMotions(): FakeMotions {
  let running: { asked: Asked; motion: { onfinish: (() => void) | null } }[] = [];
  let progress = 0;
  const own = Object.getOwnPropertyDescriptor(Element.prototype, "animate");
  Element.prototype.animate = function animate(this: Element, keyframes, options) {
    const [from, to] = keyframes as unknown as Record<string, string>[];
    const { duration, easing } = options as { duration: number; easing: string };
    progress = 0;
    const motion = {
      onfinish: null as (() => void) | null,
      effect: { getComputedTiming: () => ({ progress }) },
      cancel: () => {
        running = running.filter((each) => each.motion !== motion);
      },
      addEventListener() {},
    };
    running.push({ asked: { element: this, from, to, duration, easing } as Asked, motion });
    return motion as unknown as Animation;
  };
  onTestFinished(() => {
    if (own) Object.defineProperty(Element.prototype, "animate", own);
    else delete (Element.prototype as Partial<Element>).animate;
  });
  return {
    of: (element) => running.find(({ asked }) => asked.element === element)?.asked,
    all: () => running.map(({ asked }) => asked),
    play: (next) => {
      progress = next;
    },
    finish: () => {
      for (const { motion } of [...running]) motion.onfinish?.();
    },
  };
}
