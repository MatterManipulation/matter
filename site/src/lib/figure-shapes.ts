// The two shapes most of the docs' figures have, drawn as HTML in Matter's
// colour roles so they follow the theme and reflow by themselves: a row of
// boxes becomes a column on a narrow screen. A figure with a shape of its own
// is drawn by hand in figures.ts.

/** Text as XML carries it, inside an element. */
export const xmlText = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** One box of a flow: its name, and a line or two under it. */
export interface FlowBox {
  title: string;
  lines?: readonly string[];
  /** Matter's own part, drawn in the accent. */
  matter?: boolean;
}

/**
 * Boxes in reading order with an arrow from each to the next. A string between
 * two boxes is the word on that arrow: `flow([a, "asks", b, c])`.
 */
export function flow(parts: readonly (FlowBox | string)[]): string {
  const drawn: string[] = [];
  let last: "box" | "via" | undefined;
  for (const part of parts) {
    if (typeof part === "string") {
      if (last !== "box") throw new Error(`A flow's arrow "${part}" needs a box before it`);
      drawn.push(`<div class="fig-via">${xmlText(part)}</div>`);
      last = "via";
      continue;
    }
    if (last === "box") drawn.push('<div class="fig-via"></div>');
    const lines = (part.lines ?? []).map((line) => `<span>${xmlText(line)}</span>`).join("");
    drawn.push(
      `<div class="fig-node${part.matter ? " fig-node-matter" : ""}"><strong>${xmlText(part.title)}</strong>${lines}</div>`,
    );
    last = "box";
  }
  if (last !== "box") throw new Error("A flow ends with a box");
  return `<div class="fig-flow">${drawn.join("")}</div>`;
}

/** Several files' figures as one set, by name. A name used twice, or one in
 * `taken`, fails: a page asking for it couldn't say which it meant. */
export function joined(
  sections: readonly Record<string, string>[],
  taken: readonly string[] = [],
): Record<string, string> {
  const all: Record<string, string> = {};
  for (const figures of sections)
    for (const [name, drawn] of Object.entries(figures)) {
      if (name in all || taken.includes(name)) throw new Error(`Two figures are named ${name}`);
      all[name] = drawn;
    }
  return all;
}

/** One step of a path: who acts, and what they do. */
export interface Step {
  who: string;
  what: string;
  /** Matter's own step, drawn in the accent. */
  matter?: boolean;
}

/** A path from top to bottom, each step numbered on one rail. */
export function steps(rows: readonly Step[]): string {
  const drawn = rows
    .map(
      (row) =>
        `<div class="fig-step${row.matter ? " fig-step-matter" : ""}"><strong>${xmlText(row.who)}</strong><span>${xmlText(row.what)}</span></div>`,
    )
    .join("");
  return `<div class="fig-steps">${drawn}</div>`;
}
