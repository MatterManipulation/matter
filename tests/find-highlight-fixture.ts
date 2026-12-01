import { act } from "react";
import { expect, vi } from "vitest";
import { findOwner, runFind } from "../src/ui/conversation/find-owner.ts";

/** jsdom has no Custom Highlight API or layout. Keep the actual selected Ranges,
 * and place their text at a known document position in a 180px viewport. */
export function findGeometry(log: HTMLElement, position: (range: Range) => number = () => 900) {
  const highlights = new Map<string, Set<Range>>();
  vi.stubGlobal(
    "Highlight",
    class extends Set<Range> {
      constructor(...ranges: Range[]) {
        super(ranges);
      }
    },
  );
  vi.stubGlobal("CSS", { ...CSS, highlights });
  Object.defineProperty(log, "clientHeight", { configurable: true, value: 180 });
  vi.spyOn(log, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 500, 180));
  vi.spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(function (this: Range) {
    return new DOMRect(0, position(this) - log.scrollTop, 80, 16);
  });
  return () => {
    const ranges = [...(highlights.get("conversation-found-current") ?? [])];
    expect(ranges).toHaveLength(1);
    return ranges[0] as Range;
  };
}

export async function searchFor(scope: HTMLElement, query: string) {
  const log = scope.querySelector<HTMLElement>('[role="log"]');
  if (!log) throw new Error("No transcript");
  // As Matter's Find command runs it, for the conversation the press is in.
  await act(async () => {
    const owner = findOwner(log);
    if (owner) runFind(owner);
  });
  const field = scope.querySelector<HTMLInputElement>('input[aria-label="Find in conversation"]');
  if (!field) throw new Error("No Find field");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, query);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
