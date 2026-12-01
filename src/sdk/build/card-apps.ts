import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import { build, type Plugin } from "esbuild";
import { rolesFromHost } from "../mcp-apps.ts";
import { jsonText } from "./build-json.ts";
import { writing } from "./effects.ts";
import { esbuildShipped, metafileInputs, shippedInputs } from "./licence-notices.ts";
import { QUARK_PACKAGE } from "./package-manifest.ts";
import { QUARK_SOURCE } from "./source-manifest.ts";
import { scopeStyles } from "./style-scope.ts";

const CARD_APP = fileURLToPath(new URL("../card-app.tsx", import.meta.url));

/** Text that ends the element it is inside, kept from ending it early. */
const inside = (text: string, element: "script" | "style") =>
  text.replaceAll(`</${element}`, `<\\/${element}`);

/** What a window loads only when it draws it (Matter's diagrams, formulas,
 * each language's colours) stays out of a card's document, which is one
 * file: drawn outside Matter, those show as their text. */
const loadedLater: Plugin = {
  name: "loaded-later",
  setup(builder) {
    builder.onResolve({ filter: /.*/ }, (args) =>
      args.kind === "dynamic-import" ? { path: args.path, external: true } : undefined,
    );
  },
};

/**
 * Each card view of a quark as a standalone MCP App document,
 * `matter/cards/<view>.html`: the quark's UI, the kit and React bundled into
 * one script, its styles scoped as Matter scopes them, and Matter's roles read
 * from the host's style variables. Generated, never a builder's to edit.
 * Resolves to the files it read, and those whose code is in its script and styles.
 */
export const buildCardApps = Effect.fn("buildCardApps")(function* ({
  directory,
  output,
  quark,
  cards,
  plugins,
}: {
  directory: string;
  output: string;
  quark: { id: string; title: string };
  cards: readonly string[];
  plugins: Plugin[];
}) {
  const bundled = yield* Effect.promise(() =>
    build({
      stdin: {
        contents: `import ui from "./${QUARK_SOURCE.renderer}";
import { startCardApp } from ${jsonText(CARD_APP)};
startCardApp(ui, ${jsonText(quark)});`,
        resolveDir: directory,
        loader: "ts",
      },
      // Where its stylesheet would go: nothing is written there.
      outdir: join(directory, "card-app"),
      write: false,
      bundle: true,
      // A plain script: a host's frame may run no modules.
      format: "iife",
      platform: "browser",
      jsx: "automatic",
      minify: true,
      plugins: [...plugins, loadedLater],
      define: { "process.env.NODE_ENV": '"production"' },
      metafile: true,
      logLevel: "silent",
    }),
  );
  const text = (extension: string) =>
    bundled.outputFiles.find((file) => file.path.endsWith(extension))?.text ?? "";
  const styles = text(".css");
  const css = `${rolesFromHost()}\nhtml, body { margin: 0; background: transparent; color: var(--matter-text); font-family: var(--matter-font); }\n${styles ? scopeStyles(styles, quark.id) : ""}`;
  const script = text(".js");
  const folder = join(output, QUARK_PACKAGE.cards);
  yield* writing(() => mkdir(folder, { recursive: true }));
  for (const view of cards)
    yield* writing(() =>
      writeFile(
        join(folder, `${view}.html`),
        `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="matter-card" content="${view}">
<style>${inside(css, "style")}</style>
</head>
<body>
<div id="card"></div>
<script>${inside(script, "script")}</script>
</body>
</html>
`,
      ),
    );
  return {
    inputs: metafileInputs(bundled.metafile),
    shipped: shippedInputs(esbuildShipped(bundled.metafile)),
  };
});
