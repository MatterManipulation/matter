import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

const CODE = `export default ${JSON.stringify("x".repeat(400_000))};`;
const files: Record<string, string> = {
  "/whole.js": CODE,
  "/dropped.js": CODE,
  "/cut.js": CODE,
  "/needs.js": 'import "./dropped-part.js"; export default 1;',
  "/dropped-part.js": "export {};",
  "/throws.js": 'throw new TypeError("its own");',
  "/unparsed.js": "export default {",
  "/unlinked.js": 'import { missing } from "./whole.js"; export default missing;',
  "/dropped.css": "body { color: red }",
  "/hung.js": CODE,
  "/hung.css": "body { color: red }",
};
/** The addresses answered before: the first answer of some is dropped, cut or never sent. */
const answered = new Set<string>();
/** Each address a module or a stylesheet was asked for at, as the server heard it. */
const heard: string[] = [];

async function main() {
  const folder = dirname(process.argv.at(-1) ?? "");
  app.setPath("userData", join(folder, "profile"));
  await app.whenReady();
  const page = await readFile(join(folder, "page.js"));
  const server = createServer((request, response) => {
    // Its own socket each: the browser itself asks again for what a kept one drops.
    response.setHeader("connection", "close");
    const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
    if (pathname === "/") {
      response.setHeader("content-type", "text/html");
      return response.end('<!doctype html><script src="/page.js"></script>');
    }
    if (pathname === "/page.js") {
      response.setHeader("content-type", "text/javascript");
      return response.end(page);
    }
    const body = files[pathname];
    if (body === undefined) return response.writeHead(404).end();
    heard.push(request.url ?? "");
    const first = !answered.has(pathname);
    answered.add(pathname);
    if (first && pathname.startsWith("/dropped")) return request.socket.destroy();
    if (first && pathname.startsWith("/hung")) return;
    response.writeHead(200, {
      "content-type": pathname.endsWith(".css") ? "text/css" : "text/javascript",
      "content-length": Buffer.byteLength(body),
      "cache-control": "max-age=31536000, immutable",
    });
    if (first && pathname === "/cut.js")
      return response.write(body.slice(0, 150_000), () => request.socket.destroy());
    response.end(body);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No port");
  const window = new BrowserWindow({ width: 400, height: 300, webPreferences: { sandbox: true } });
  try {
    await window.loadURL(`http://127.0.0.1:${address.port}/`);
    const run = (code: string) => window.webContents.executeJavaScript(code);
    const came: Record<string, unknown> = {};
    for (const name of ["whole", "dropped", "cut", "needs", "throws", "unparsed", "unlinked"])
      came[name] = await run(`window.asks("/${name}.js")`);
    came.styled = await run('window.styled("/dropped.css")');
    came.hung = await run('window.hung("/hung.js", "/hung.css")');
    process.stdout.write(`CAME ${JSON.stringify({ came, heard })}\n`);
  } catch (error) {
    process.stderr.write(String(error));
    process.exitCode = 1;
  } finally {
    window.destroy();
    server.closeAllConnections();
    server.close();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
void main();
