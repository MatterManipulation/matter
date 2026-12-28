// pnpm dev: build once, run Matter on this checkout's build output, then rebuild only
// what each edit touches. A change to the quark process restarts every quark, a
// shell renderer change reloads the window, and a change to the shell or the
// server, the quark host's included, asks for a restart (type rs), which starts
// both again: the shell forks the server. A quark's own edits reach Matter
// through `matter-quark dev` in its repository. Arguments go to Electron, e.g.
// --remote-debugging-port=9334.
import { spawn } from "node:child_process";
import { createRequire, registerHooks } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

/** This checkout's files the build itself runs, rather than bundles: this
 * process keeps the version it loaded, so an edit to one needs a fresh run. */
const tooling = new Set(
  ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"].map((file) =>
    join(resolve(import.meta.dirname, ".."), file),
  ),
);
tooling.add(fileURLToPath(import.meta.url));
registerHooks({
  resolve(specifier, context, next) {
    const resolved = next(specifier, context);
    if (resolved.url.startsWith("file:")) {
      const file = fileURLToPath(resolved.url);
      const path = relative(resolve(import.meta.dirname, ".."), file);
      const parts = path.split(sep);
      // The build's own output (artifacts/, dist/) changes on every build.
      const generated = ["artifacts", "dist"].includes(parts[0] ?? "");
      if (!path.startsWith("..") && !generated && !parts.includes("node_modules"))
        tooling.add(file);
    }
    return resolved;
  },
});
const {
  buildAgentProcess,
  buildAll,
  buildDesktop,
  buildKit,
  buildQuarkProcess,
  buildRenderer,
  buildThemes,
  root,
} = await import("./build-steps.mjs");
const { watchFolder } = await import("../src/sdk/build/watch.ts");
const { isGenerated } = await import("../src/sdk/build/generated.ts");

const electron = createRequire(import.meta.url)("electron");
// Matter runs with the environment this script was started with: Vite's build
// sets NODE_ENV=production in this process, and Matter would hand it to all it
// starts, npm installing a quark's packages among them.
const environment = { ...process.env };
const steps = {
  desktop: buildDesktop,
  "quark-process": buildQuarkProcess,
  agent: buildAgentProcess,
  kit: buildKit,
  renderer: () => buildRenderer({ quiet: true }),
  themes: buildThemes,
};
/** What Matter does once a step is rebuilt. The kit is read by the next install. */
const effect = (step) =>
  step === "renderer"
    ? "reload"
    : step === "desktop" || step === "themes"
      ? "restart"
      : step === "kit"
        ? "restart"
        : step === "agent"
          ? "restart-agent"
          : "restart-quarks";
const say = (message) => console.log(`[dev] ${message}`);

let began = Date.now();
/** Step name -> the source files it read in its last successful build. */
const inputs = new Map(
  [...(await buildAll({ quiet: true }))].map(([step, files]) => [step, new Set(files)]),
);
say(`Built in ${((Date.now() - began) / 1000).toFixed(1)} s. Watching for changes.`);

/** The steps an edited file belongs to: whatever read it last time, plus the
 * shell area it sits in, which covers files nothing imports yet. */
function stepsFor(file) {
  const path = relative(root, file);
  const owners = new Set();
  for (const [step, files] of inputs) if (files.has(file)) owners.add(step);
  if (path.startsWith(`src${sep}renderer${sep}`) || path === "vite.config.ts")
    owners.add("renderer");
  if (path.startsWith(`src${sep}themes${sep}`)) owners.add("themes");
  // The kit packs this as it is, whatever the command imports. The docs it
  // packs too are under a folder this script doesn't watch: the next kit build
  // takes them.
  const parts = path.split(sep);
  if (path === "tsconfig.json") owners.add("kit");
  if (
    ["sdk", "ui", "testing"].some((kit) => path.startsWith(`src${sep}${kit}${sep}`)) &&
    !parts.includes("dist") &&
    !parts.includes("node_modules")
  )
    owners.add("kit");
  // The quarks Matter ships build with the kit: a file or folder added to one,
  // which no build read yet, rebuilds them, and the build's reading watches it.
  // Not what installing or building writes.
  if (parts[0] === "quarks" && !parts.some(isGenerated)) owners.add("kit");
  // The kit carries the templates, so a file added to one packs it again too.
  if (parts[0] === "templates" && !parts.some(isGenerated)) owners.add("kit");
  return owners;
}

let matter;
let restarting = false;
function start() {
  matter = spawn(electron, [root, "--matter-dev", ...process.argv.slice(2)], {
    stdio: ["pipe", "inherit", "inherit"],
    env: environment,
  });
  matter.on("exit", (code) => {
    if (restarting) return;
    watcher.close();
    process.exit(code ?? 0);
  });
}
/** Asks the Matter this script started to quit, and ends that exact process if it won't. */
function stop() {
  const child = matter;
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((done) => {
    const timer = setTimeout(() => child.kill("SIGTERM"), 15_000);
    child.once("exit", () => {
      clearTimeout(timer);
      done();
    });
    child.stdin.write("quit\n");
  });
}
const send = (command) => {
  if (matter?.exitCode === null) matter.stdin.write(`${command}\n`);
};

let changed = new Set();
let timer;
let building = false;
async function rebuild() {
  building = true;
  const files = changed;
  changed = new Set();
  const due = new Set([...files].flatMap((file) => [...stepsFor(file)]));
  const order = ["desktop", "quark-process", "agent", "kit", "renderer", "themes"];
  const rank = (step) => (order.includes(step) ? order.indexOf(step) : order.length);
  began = Date.now();
  const built = [];
  for (const step of [...due].sort((a, b) => rank(a) - rank(b))) {
    try {
      const read = (await steps[step]()).inputs;
      inputs.set(step, new Set(read));
      built.push(step);
    } catch (error) {
      say(`${step} did not build; Matter keeps what it runs.\n${error.message ?? error}`);
    }
  }
  watcher.alone(readFolders());
  if (built.length) {
    const effects = new Set(built.map(effect));
    const done = [];
    if (effects.has("restart-quarks")) {
      send("restart-quarks");
      done.push("quarks restarting");
    }
    if (effects.has("restart-agent")) {
      send("restart-agent");
      done.push("agent restarting");
    }
    if (effects.has("reload")) {
      send("reload");
      done.push("window reloading");
    }
    if (effects.has("restart"))
      done.push("the shell or the server changed: type rs and Enter to restart Matter");
    if (effects.has("none")) done.push("the next install uses it");
    say(
      `${built.join(", ")} rebuilt in ${((Date.now() - began) / 1000).toFixed(1)} s; ${done.join("; ")}.`,
    );
  }
  building = false;
  if (changed.size) await rebuild();
}

/** The checkout's own sources and build scripts, watched whole; with the
 * checkout's top level, they hold every file of Matter's a build reads. The
 * quarks it ships are watched folder by folder, as the kit's build read them,
 * so their node_modules cost no watch. */
const SOURCES = new Set(["src", "scripts"]);
/** The folders of the other files a build or this script read, such as a
 * package's in node_modules, each watched alone: a change to one rebuilds what
 * read it, and the rest of node_modules costs no watch. */
function readFolders() {
  const folders = new Set();
  for (const file of [...tooling, ...[...inputs.values()].flatMap((files) => [...files])]) {
    // Vite's own modules are named, not files.
    if (!isAbsolute(file)) continue;
    const folder = dirname(file);
    if (folder !== root && !SOURCES.has(relative(root, folder).split(sep)[0])) folders.add(folder);
  }
  return folders;
}

const announced = new Set();
const watcher = watchFolder(
  root,
  (name) => SOURCES.has(name),
  (file) => {
    // A module can be both: the bundles that read it still rebuild.
    if (tooling.has(file) && !announced.has(file)) {
      announced.add(file);
      say(
        `${relative(root, file)} changed; the build runs the version it started with. Stop and run pnpm dev again.`,
      );
    }
    if (!stepsFor(file).size) return;
    changed.add(file);
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!building) void rebuild();
    }, 150);
  },
);
watcher.alone(readFolders());

createInterface({ input: process.stdin }).on("line", async (line) => {
  if (line.trim() !== "rs" || restarting) return;
  restarting = true;
  await stop();
  restarting = false;
  say("Restarting Matter.");
  start();
});
process.on("SIGINT", () => {
  restarting = true;
  void stop().then(() => process.exit(130));
});
start();
