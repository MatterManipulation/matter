import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  bundleMain,
  bundleShellPage,
  drawable,
  jsonLines,
  runElectron,
  themeStyle,
} from "./electron-page.ts";
import { tempFolder } from "./temp-folder.ts";

/** The first open's agent card and its real CSS in Matter's smallest window,
 * pressed and keyed as a person does; what it says of each case. */
async function fitted() {
  const folder = await tempFolder("agent-card-fit");
  await bundleShellPage("tests/fixtures/agent-card-fit/page.tsx", join(folder, "page.js"));
  await bundleMain("tests/fixtures/agent-card-fit/main.ts", join(folder, "main.cjs"));
  await writeFile(
    join(folder, "page.html"),
    `<!doctype html><link rel="stylesheet" href="page.css"><style>html,body,#root{height:100%;margin:0}body{${themeStyle()};--matter-font:sans-serif}*{animation:none!important;transition:none!important}</style><div id="root"></div><script src="page.js"></script>`,
  );
  const [fit] = jsonLines(
    await runElectron([join(folder, "main.cjs"), join(folder, "page.html")]),
    "FIT ",
  );
  return fit;
}

test.skipIf(!drawable)(
  "the first open's agent card keeps Later and Next in sight and pressable in Matter's smallest window, its last choice never under them at any size, Enter goes on where an engine is proposed, and nothing takes a press while a choice is on its way",
  async () => {
    const fit = await fitted();
    expect(fit.size).toEqual([980, 680]);
    // Every engine found: the first is proposed, Next has the focus, and Enter is Next.
    expect(fit.five.focus).toEqual({ tag: "BUTTON", name: "Next" });
    expect(fit.five.enter).toEqual(["open", "set-access", "choose"]);
    // Taller than the window allows: its choices scroll, its actions stay.
    expect(fit.five.card.scrolls).toBe(true);
    expect(fit.five.card.bottom).toBeLessThanOrEqual(680);
    expect(fit.five.actions).toEqual([
      { name: "Later", inSight: true, reached: true, heard: ["open", "Later"] },
      { name: "Next", inSight: true, reached: true, heard: ["open", "set-access", "choose"] },
    ]);
    // None found: nothing proposed, the title holds the focus, Enter and Next do nothing.
    expect(fit.none.focus).toEqual({ tag: "H2", name: "Choose your agent" });
    expect(fit.none.enter).toEqual(["open"]);
    // A choice on its way: nothing on the card takes a press, and it says what it does.
    expect(fit.pending).toEqual({
      off: ["Later", "Claude", "Codex", "Works on its own", "Asks before each change"],
      next: "true",
      said: "Choosing Claude",
      heard: ["open", "set-access", "choose"],
    });
    // Its last choice, scrolled to its end, never under its actions, at any size.
    for (const size of ["1280x820", "980x680", "390x844", "320x640"])
      expect(fit.clear[size], size).toMatchObject({
        painted: false,
        overlap: 0,
        inCard: true,
      });
    expect(fit.none.actions).toEqual([
      { name: "Later", inSight: true, reached: true, heard: ["open", "Later"] },
      { name: "Next", inSight: true, reached: true, heard: ["open"] },
    ]);
  },
);
