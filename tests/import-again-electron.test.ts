// What a real Chromium rejects an import with: a request dropped or cut, told
// apart from a module that failed by itself, and what an ask again brings.
import { join } from "node:path";
import { expect, test } from "vitest";
import { bundleMain, bundlePage, drawable, jsonLines, runElectron } from "./electron-page.ts";
import { tempFolder } from "./temp-folder.ts";

test.skipIf(!drawable)(
  "a module dropped or cut on its way, or whose own part was, arrives when asked again, as one whose request hangs does; one that throws, doesn't parse or doesn't link failed by itself",
  async () => {
    const folder = await tempFolder("import-again");
    await bundlePage("tests/fixtures/import-again/page.ts", join(folder, "page.js"));
    await bundleMain("tests/fixtures/import-again/main.ts", join(folder, "main.cjs"));
    const [{ came, heard }] = jsonLines(
      await runElectron([join(folder, "main.cjs"), join(folder, "page.js")]),
      "CAME ",
    );
    expect(came).toEqual({
      whole: ["loaded"],
      dropped: ["dropped", "loaded"],
      cut: ["dropped", "loaded"],
      needs: ["dropped", "loaded"],
      throws: ["dropped", "failed"],
      unparsed: ["failed"],
      unlinked: ["failed"],
      styled: [false, true],
      hung: ["loaded", true],
    });
    // A module that ran is asked of the server once, however often it is imported.
    expect(heard.filter((each: string) => each.startsWith("/throws.js"))).toEqual(["/throws.js"]);
  },
);
