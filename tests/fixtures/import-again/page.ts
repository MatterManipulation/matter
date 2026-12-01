// What a quark's UI is asked for with, in a real browser, over a server that
// drops or cuts the first answers.
import { importing } from "../../../src/renderer/quark-import.ts";
import { styling } from "../../../src/renderer/quark-style.ts";

/** What three asks of `path` came to, stopped at the first that settled. */
async function asks(path: string) {
  const ask = importing<{ default: unknown }>(path, (url) => import(/* @vite-ignore */ url));
  const came: string[] = [];
  for (let nth = 0; nth < 3; nth++) {
    const { kind } = await ask();
    came.push(kind);
    if (kind !== "dropped") break;
  }
  return came;
}

/** Whether a stylesheet had arrived after its first answer, and its second. */
async function styled(path: string) {
  const style = styling(path, () => {});
  const arrived: boolean[] = [];
  for (let nth = 0; nth < 2; nth++) {
    await style.ask();
    arrived.push(style.arrived());
  }
  return arrived;
}

/** What a second ask came to while the first hangs: of a module, and of a stylesheet. */
async function hung(module: string, sheet: string) {
  const ask = importing<unknown>(module, (url) => import(/* @vite-ignore */ url));
  void ask();
  const { kind } = await ask();
  const style = styling(sheet, () => {});
  void style.ask();
  await style.ask();
  return [kind, style.arrived()];
}

Object.assign(window, { asks, styled, hung });
