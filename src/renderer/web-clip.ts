interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What an ancestor leaves in view of its content: its padding box, on each
 * axis it clips, with its corners' radii from the top left, clockwise. */
export interface Clip {
  box: Box;
  x: boolean;
  y: boolean;
  radii: readonly [number, number, number, number];
}

/** The part of `slot` its clipping ancestors leave in view, as the
 * `clip-path` of a box drawn exactly over the slot. A corner is rounded by an
 * ancestor's own where it reaches it, and by less the further in it sits: an
 * arc that never shows the page outside an ancestor's corner, and may cut a
 * sliver more than the corner does. */
export function pageClip(slot: Box, clips: readonly Clip[]): string {
  let left = slot.x;
  let top = slot.y;
  let right = slot.x + slot.width;
  let bottom = slot.y + slot.height;
  for (const { box, x, y } of clips) {
    if (x) {
      left = Math.max(left, box.x);
      right = Math.min(right, box.x + box.width);
    }
    if (y) {
      top = Math.max(top, box.y);
      bottom = Math.min(bottom, box.y + box.height);
    }
  }
  // Wholly clipped away on an axis: nothing of it shows.
  left = Math.min(left, slot.x + slot.width);
  top = Math.min(top, slot.y + slot.height);
  right = Math.max(left, right);
  bottom = Math.max(top, bottom);
  const corners = [
    [left, top],
    [right, top],
    [right, bottom],
    [left, bottom],
  ] as const;
  const radii = corners.map(([x, y], at) =>
    Math.max(
      0,
      ...clips
        .filter((clip) => clip.x && clip.y)
        .map(({ box, radii }) => {
          const cornerX = box.x + (at === 1 || at === 2 ? box.width : 0);
          const cornerY = box.y + (at >= 2 ? box.height : 0);
          return (radii[at] ?? 0) - Math.max(Math.abs(x - cornerX), Math.abs(y - cornerY));
        }),
    ),
  );
  const insets = [
    top - slot.y,
    slot.x + slot.width - right,
    slot.y + slot.height - bottom,
    left - slot.x,
  ];
  const px = (values: readonly number[]) => values.map((value) => `${value}px`).join(" ");
  return `inset(${px(insets)} round ${px(radii)})`;
}

const CLIPS = /auto|scroll|hidden|clip/;
const LENGTH = /^(-?[\d.]+)(px|%)$/;
/** A length and a per cent together, as Chromium computes a mix of both. */
const SUM = /^calc\((\S+) ([+-]) (\S+)\)$/;

/** A computed length-percentage in pixels: `px` scaled `by` a transform, `%`
 * of `of`, or the sum or difference of two; none for anything else. */
function pixelsOf(text: string, of: number, by: number): number {
  const plain = LENGTH.exec(text);
  if (plain) return plain[2] === "%" ? (Number(plain[1]) / 100) * of : Number(plain[1]) * by;
  const sum = SUM.exec(text);
  if (!sum) return Number.NaN;
  const [, first = "", sign, second = ""] = sum;
  const a = pixelsOf(first, of, by);
  const b = pixelsOf(second, of, by);
  return sign === "+" ? a + b : a - b;
}

/** The words of `text`, split at spaces where no parenthesis is open. */
function wordsOf(text: string): string[] {
  const words: string[] = [];
  let depth = 0;
  let word = "";
  for (const character of text) {
    if (character === "(") depth += 1;
    if (character === ")") depth -= 1;
    if (depth === 0 && /\s/.test(character)) {
      if (word) words.push(word);
      word = "";
    } else word += character;
  }
  if (word) words.push(word);
  return words;
}

/** What a computed `clip-path` of `inset()` leaves of `box`, its element's
 * border box as drawn, whose transform scaled the lengths by `scale`; nothing
 * for any other shape, which cuts no page. Its rounding isn't read: the page
 * is cut square there. */
export function insetCut(clipPath: string, box: Box, scale = { x: 1, y: 1 }): Box | undefined {
  const inside = /^inset\((.*)\)$/.exec(clipPath)?.[1];
  if (inside === undefined) return undefined;
  const words = wordsOf(inside);
  const round = words.indexOf("round");
  const sides = round === -1 ? words : words.slice(0, round);
  if (!sides.length || sides.length > 4) return undefined;
  // As CSS reads one to four lengths: top, right, bottom, left.
  const cuts = [0, 1, 2, 3].map((at) =>
    pixelsOf(
      sides[at] ?? sides[at - 2] ?? sides[0] ?? "",
      at % 2 ? box.width : box.height,
      at % 2 ? scale.x : scale.y,
    ),
  );
  const [top = 0, right = 0, bottom = 0, left = 0] = cuts;
  if (cuts.some(Number.isNaN)) return undefined;
  return {
    x: box.x + left,
    y: box.y + top,
    width: Math.max(0, box.width - left - right),
    height: Math.max(0, box.height - top - bottom),
  };
}

/** Every ancestor of `slot` that cuts its content, as it stands now, nearest
 * first: by its overflow, or by a `clip-path` of `inset()`, as a panel lying
 * over a layout's main area cuts it. Each is taken to cut the slot, as an
 * ancestor that scrolls or holds it does: one the slot's own positioning takes
 * it out of still cuts its page. */
export function clipsOf(slot: HTMLElement): (Clip & { element: HTMLElement })[] {
  const clips: (Clip & { element: HTMLElement })[] = [];
  for (let element = slot.parentElement; element; element = element.parentElement) {
    const style = getComputedStyle(element);
    const x = CLIPS.test(style.overflowX);
    const y = CLIPS.test(style.overflowY);
    const shaped = style.clipPath.startsWith("inset(");
    if (!x && !y && !shaped) continue;
    const outer = element.getBoundingClientRect();
    // An ancestor's transform scales the padding box with the rest.
    const scaleX = element.offsetWidth ? outer.width / element.offsetWidth : 1;
    const scaleY = element.offsetHeight ? outer.height / element.offsetHeight : 1;
    const cut = shaped
      ? insetCut(
          style.clipPath,
          { x: outer.x, y: outer.y, width: outer.width, height: outer.height },
          { x: scaleX, y: scaleY },
        )
      : undefined;
    if (cut) clips.push({ element, box: cut, x: true, y: true, radii: [0, 0, 0, 0] });
    if (!x && !y) continue;
    // A radius in per cent is of the box: taken of its shorter side, as a circle's is.
    const radius = (value: string) => {
      const size = Number.parseFloat(value) || 0;
      const px = value.includes("%")
        ? (size / 100) * Math.min(element.offsetWidth, element.offsetHeight)
        : size;
      return Math.max(0, px - element.clientLeft) * scaleX;
    };
    clips.push({
      element,
      box: {
        x: outer.left + element.clientLeft * scaleX,
        y: outer.top + element.clientTop * scaleY,
        width: element.clientWidth * scaleX,
        height: element.clientHeight * scaleY,
      },
      x,
      y,
      radii: [
        radius(style.borderTopLeftRadius),
        radius(style.borderTopRightRadius),
        radius(style.borderBottomRightRadius),
        radius(style.borderBottomLeftRadius),
      ],
    });
  }
  return clips;
}
