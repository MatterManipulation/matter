import { expect, test } from "vitest";
import { publicEntry } from "../src/agent/public-agent.ts";
import type { Entry } from "../src/agent/view.ts";
import { browse, sentMessages as publicSent } from "../src/ui/conversation/history.ts";

const user = (id: string, text: string): Entry => ({
  kind: "user",
  id,
  at: 1,
  text,
  delivery: { state: "accepted", turn: id },
});

test("what was sent comes back newest first, once in a row, and never without words", () => {
  const entries: Entry[] = [
    user("1", "deploy it"),
    { kind: "agent", id: "a", at: 1, turn: null, text: "Done.", engine: "claude" },
    user("2", "check the logs"),
    user("3", "check the logs"),
    user("4", "   "),
    user("5", "deploy it"),
  ];
  expect(sentMessages(entries)).toEqual(["deploy it", "check the logs", "deploy it"]);
});

test("Up walks back from the start and Down returns from the end, to what was being typed", () => {
  const sent = ["newest", "older", "oldest"];
  // The composer leaves the caret where the same key goes on: Up at the start, Down at the end.
  const at = (text: string, name: "ArrowUp" | "ArrowDown") =>
    name === "ArrowUp" ? { start: 0, end: 0 } : { start: text.length, end: text.length };
  let shown = "half typed";
  let browsing = null as Parameters<typeof browse>[1]["browsing"];
  const key = (name: "ArrowUp" | "ArrowDown") => {
    const next = browse(name, { text: shown, caret: at(shown, name), browsing, sent });
    if (next) ({ text: shown, browsing } = next);
    return next !== undefined;
  };
  expect(key("ArrowDown")).toBe(false);
  expect(key("ArrowUp")).toBe(true);
  expect(shown).toBe("newest");
  key("ArrowUp");
  key("ArrowUp");
  expect(shown).toBe("oldest");
  // Past the oldest, the key moves the caret as usual.
  expect(key("ArrowUp")).toBe(false);
  key("ArrowDown");
  expect(shown).toBe("older");
  key("ArrowDown");
  key("ArrowDown");
  expect(shown).toBe("half typed");
  expect(browsing).toBeNull();
});

test("in a message of several lines, or one long line that wraps, the arrows move the caret first, and a selection keeps them", () => {
  const sent = ["sent before"];
  for (const text of ["first line\nsecond line", "one long line the composer wraps onto several"]) {
    const up = (start: number, end = start) =>
      browse("ArrowUp", { text, caret: { start, end }, browsing: null, sent });
    expect(up(text.length)).toBeUndefined();
    expect(up(3)).toBeUndefined();
    expect(up(0)?.text).toBe("sent before");
    expect(up(0, 5)).toBeUndefined();
  }
  const text = "first line\nsecond line";
  const down = (start: number) =>
    browse("ArrowDown", {
      text,
      caret: { start, end: start },
      browsing: { at: 0, draft: "" },
      sent,
    });
  expect(down(3)).toBeUndefined();
  expect(down(text.length)?.text).toBe("");
});

function sentMessages(entries: readonly import("../src/home/transcript.ts").Entry[]) {
  return publicSent(entries.map(publicEntry));
}
