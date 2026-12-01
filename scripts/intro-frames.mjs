// Serves the first open's intro on its own, at any moment, for checking it frame by frame:
// node scripts/intro-frames.mjs [port], then open the address it prints with ?at=<seconds>
// (scripts/intro-frames/main.tsx says what else it takes). A development tool: nothing here ships.
import { createReadStream, existsSync } from "node:fs";
import { resolve, sep } from "node:path";
import { createServer } from "vite";

const root = resolve(import.meta.dirname, "..");
const assets = resolve(root, "src/renderer/assets");
const server = await createServer({
  configFile: false,
  root: resolve(root, "scripts/intro-frames"),
  publicDir: false,
  plugins: [
    {
      // the fonts load from ./assets/fonts, as in Matter's window
      name: "matter-assets",
      configureServer(vite) {
        vite.middlewares.use("/assets", (request, response, next) => {
          const file = resolve(
            assets,
            `.${decodeURIComponent((request.url ?? "").split("?")[0] ?? "")}`,
          );
          if (!file.startsWith(assets + sep) || !existsSync(file)) return next();
          createReadStream(file).pipe(response);
        });
      },
    },
  ],
  server: { host: "127.0.0.1", port: Number(process.argv[2] ?? 5193), fs: { allow: [root] } },
  logLevel: "warn",
});
await server.listen();
server.printUrls();
