import { resolve } from "node:path";
import { build } from "esbuild";
import { expect, test } from "vitest";
import { isShared } from "../src/sdk/react-modules.ts";

/** What each holds for the whole page: Escape's one stack, what a menu was
 * opened from, the answers lost on their way, what is typed on a question, and
 * which one is in front. */
const HELD_ONCE = [
  "src/ui/escape-core.ts",
  "src/ui/popover.ts",
  "src/ui/conversation/lost-answers.ts",
  "src/ui/conversation/question-drafts.ts",
  "src/ui/conversation/ask-in-front.ts",
];

test("Matter's page carries no second copy of what the kit holds once, so one Escape closes one layer", async () => {
  const { metafile } = await build({
    entryPoints: [resolve("src/renderer/main.tsx")],
    bundle: true,
    write: false,
    outdir: resolve("dist"),
    format: "esm",
    splitting: true,
    metafile: true,
    logLevel: "silent",
    loader: { ".css": "empty", ".wav": "empty", ".woff2": "empty", ".png": "empty" },
    plugins: [
      {
        name: "the page's import map",
        setup(page) {
          page.onResolve({ filter: /.*/ }, ({ path }) =>
            isShared(path) || path.includes("?url") ? { path, external: true } : undefined,
          );
        },
      },
    ],
  });
  const carried = Object.values(metafile.outputs)
    .flatMap(({ inputs }) => Object.entries(inputs))
    .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
    .map(([file]) => file);
  expect(carried).toContain("src/renderer/WaitingDialog.tsx");
  expect(HELD_ONCE.filter((file) => carried.includes(file))).toEqual([]);
});
