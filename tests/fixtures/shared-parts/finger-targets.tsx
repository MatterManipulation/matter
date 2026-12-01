// Under a finger, what a control takes a press on, laid out for real: a
// search field holding words, its Clear glyph kept small and its target
// 40 px round it.
import { Button, SearchField, Switch, TextField } from "@matter/ui";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Copyable } from "../../../src/renderer/settings/connections/copy.tsx";
import { SettingRow, SettingsCard } from "../../../src/ui/settings.tsx";

/** Draws a search field holding words, measures what a press around its
 * Clear lands on, and takes it away again. */
export function readFingerTargets() {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:20px;top:20px;width:240px";
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() =>
    root.render(<SearchField label="Search settings" value="time" onValue={() => {}} />),
  );
  const clear = host.querySelector<HTMLButtonElement>(".matter-search-clear");
  if (!clear) throw Error("No Clear drawn");
  const glyph = clear.getBoundingClientRect();
  const [x, y] = [glyph.left + glyph.width / 2, glyph.top + glyph.height / 2];
  /** Whether a press `dx`, `dy` from Clear's centre lands on it. */
  const lands = (dx: number, dy: number) => {
    const at = document.elementFromPoint(x + dx, y + dy);
    return at !== null && clear.contains(at);
  };
  const read = {
    coarse: matchMedia("(pointer: coarse)").matches,
    glyph: { width: glyph.width, height: glyph.height },
    // 19 px out from the centre each way is inside a 40 px target; 21 is past it.
    inside: [lands(-19, 0), lands(19, 0), lands(0, -19), lands(0, 19)],
    outside: [lands(-21, 0), lands(0, -21), lands(0, 21)],
  };
  root.unmount();
  host.remove();
  return read;
}

/** How far a press reaches `control`, hit-tested from its centre outward
 * along each axis: the target's width and height a finger has. */
function reach(control: Element) {
  const box = control.getBoundingClientRect();
  const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
  const lands = (dx: number, dy: number) => {
    const at = document.elementFromPoint(x + dx, y + dy);
    return at !== null && control.contains(at);
  };
  const out = (dx: number, dy: number) => {
    let n = 0;
    while (n < 30 && lands(dx * (n + 1), dy * (n + 1))) n++;
    return n;
  };
  return { width: out(-1, 0) + out(1, 0) + 1, height: out(0, -1) + out(0, 1) + 1 };
}

/** The small controls Settings draws, each in the line it sits in, and how
 * far a press reaches each, hit-tested: a switch and a copy beside an address
 * in the rows General and Remote access draw them in, a heading that leads
 * to a quark's page, a link in a sentence, and a field. */
export function readSmallReaches() {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:20px;top:20px;width:300px;font:13px sans-serif";
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() =>
    root.render(
      <>
        {/* In the rows Settings draws them in: General's Sound, and Remote
            access's switch with its address to copy. */}
        <SettingsCard title="General">
          <SettingRow name="Sound" description="When an agent finishes or needs you.">
            <Switch label="Sound" checked={false} onChange={() => {}} />
          </SettingRow>
        </SettingsCard>
        <SettingsCard title="Remote access">
          <SettingRow
            name="Remote access"
            description={
              <Copyable text="https://computer.example.ts.net:40595" label="Copy the address" />
            }
          >
            <Switch label="Remote access" checked onChange={() => {}} />
          </SettingRow>
        </SettingsCard>
        <h3 className="matter-settings-card-title" style={{ margin: "40px 0" }}>
          <button type="button" className="matter-settings-heading-link">
            Board
          </button>
        </h3>
        <p style={{ margin: "40px 0" }}>
          Turn it on in{" "}
          <button type="button" className="quark-link">
            Quarks
          </button>{" "}
          to allow these.
        </p>
        <TextField aria-label="Name" />
      </>,
    ),
  );
  const named = (label: string) => {
    const found = [...host.querySelectorAll("button, input")].find(
      (each) => each.getAttribute("aria-label") === label || each.textContent === label,
    );
    if (!found) throw Error(`No ${label} drawn`);
    return found;
  };
  const read = Object.fromEntries(
    ["Sound", "Remote access", "Copy the address", "Board", "Quarks", "Name"].map((label) => [
      label,
      reach(named(label)),
    ]),
  );
  root.unmount();
  host.remove();
  return read;
}

/** What a press reaches of `control`: its box, and its `::before` where that
 * reaches past it (the finger's reach rule). */
function target(control: Element) {
  const box = control.getBoundingClientRect();
  const before = getComputedStyle(control, "::before");
  const out = (side: string) =>
    before.content !== "none" && before.position === "absolute"
      ? Math.max(0, -Number.parseFloat(side) || 0)
      : 0;
  return {
    left: box.left - out(before.left),
    top: box.top - out(before.top),
    right: box.right + out(before.right),
    bottom: box.bottom + out(before.bottom),
  };
}

/** Controls that sit side by side in Settings: a quark's Tools heading with
 * its On/Off, in Settings' page, and a failure notice whose three links
 * wrap in a narrow card. Each one's target, and the pairs whose targets
 * overlap, which take each other's presses. */
export function readTargetsTogether() {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:20px;top:20px;width:220px;font:13px sans-serif";
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() =>
    root.render(
      <div className="settings-content">
        <div className="quark-tools-head">
          <h3 className="matter-settings-card-title">Edit files</h3>
          <Button size="sm" variant="link" className="settings-quiet-link">
            On
          </Button>
        </div>
        <div className="quark-notice" role="alert">
          <span>Board doesn't run</span>
          <button type="button" className="quark-link">
            Start again
          </button>
          <button type="button" className="quark-link">
            Ask Matter to fix it
          </button>
          <button type="button" className="quark-link">
            Its log
          </button>
        </div>
      </div>,
    ),
  );
  const controls = [...host.querySelectorAll("button")];
  const targets = controls.map((control) => ({
    name: control.textContent ?? "",
    ...target(control),
  }));
  const overlaps = targets.flatMap((one, at) =>
    targets
      .slice(at + 1)
      .filter(
        (other) =>
          Math.min(one.right, other.right) - Math.max(one.left, other.left) > 0.5 &&
          Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top) > 0.5,
      )
      .map((other) => [one.name, other.name]),
  );
  const read = {
    sizes: targets.map(({ name, left, top, right, bottom }) => ({
      name,
      width: right - left,
      height: bottom - top,
    })),
    overlaps,
  };
  root.unmount();
  host.remove();
  return read;
}

Object.assign(window, { readFingerTargets, readSmallReaches, readTargetsTogether });
