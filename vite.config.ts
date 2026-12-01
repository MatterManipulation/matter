import { resolve } from "node:path";
import { defineConfig } from "vite";
import { pageHead } from "./scripts/page-head.ts";
import { isShared, sharedModules, sharedPrefixes, vendorName } from "./src/sdk/react-modules.ts";

const importMap = JSON.stringify({
  imports: Object.fromEntries(
    sharedModules
      .map((name) => [name, `/vendor/${vendorName(name)}.js`])
      .concat(sharedPrefixes.map((prefix) => [prefix, `/vendor/${prefix}`])),
  ),
});
export default defineConfig({
  root: "src/renderer",
  base: "./",
  plugins: [
    {
      name: "matter-import-map",
      transformIndexHtml: {
        order: "pre",
        handler: (html) => pageHead(html.replace('"__IMPORT_MAP__"', importMap)),
      },
    },
  ],
  build: {
    outDir: resolve("dist/renderer"),
    emptyOutDir: false,
    rolldownOptions: { external: isShared },
  },
});
