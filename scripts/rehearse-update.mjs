// pnpm rehearse --app <A's app folder> --served <B signed> --site http://127.0.0.1:<port>
//   [--runs 1,2,3,4,5,6] [--large-mib 2048] [--keep]
// The A to B rehearsal (docs/releasing.md): release A, packaged as a test
// build, updated by release B, a later test build that raises the home's
// format, and taking the home back when B fails. It installs a copy of A,
// serves `--served` (what `pnpm release --out` signed B into) at `--site` on
// 127.0.0.1 only, makes a format-7 home with real-looking data that A starts
// on once, and runs each case on a fresh copy of it:
//   1. B good: A downloads B and restarts into it; B migrates and opens.
//   2. B dies before the home's header rises, at both its tries; A puts the
//      home back.
//   3. B dies after the header rose, before its commit; the same.
//   4. A's server is killed midway through putting a large tree back; the
//      next start finishes it.
//   5. The backup is gone after B died: A refuses, changing nothing.
//   6. After a restore, whether A offers B again, and what it says of B.
// B's death is its own switch, MATTER_REHEARSAL_B, which only the
// rehearsal's release B reads. A start that fails shows its box, and quitting
// that box opens Matter again by itself (`startWatch`): the runs follow those
// starts by the home's own log. Every home is inside the system's temporary
// folder; the work folder is removed at the end unless --keep. On Linux,
// Matter draws on an X display of the rehearsal's own; elsewhere on the
// session's own screen, which over ssh on Windows is one nobody sees, where
// its pages may not be pictured: the logs, the home's records and its hashes
// are the evidence, and a picture is kept wherever one can be taken.
import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import * as Effect from "effect/Effect";
import { validateSnapshot } from "../src/home/restore.ts";
import { platformOf } from "../src/platforms.ts";
import { RESTORING_NOTICE } from "../src/shell/starting.ts";
import { LAYOUTS } from "./app-layout.mjs";
import {
  copyHome,
  differences,
  hashOf,
  insideTemp,
  makeHome,
  NOTES,
  notesRows,
  tempFolder,
  treeOf,
  WAL_ROW,
} from "./rehearse-homes.mjs";
import {
  evaluate,
  executableOf,
  forceEnd,
  freePort,
  kill,
  launch,
  mainPage,
  mainsOf,
  opened,
  ownDisplay,
  pagesOf,
  picture,
  press,
  quit,
  screen,
  serverOf,
  tool,
  waitFor,
} from "./rehearse-matter.mjs";
import { serverAloneStart } from "./server-alone.ts";

const { values } = parseArgs({
  options: {
    app: { type: "string" },
    served: { type: "string" },
    site: { type: "string" },
    runs: { type: "string", default: "1,2,3,4,5,6" },
    "large-mib": { type: "string", default: "2048" },
    keep: { type: "boolean", default: false },
  },
});
if (!values.app || !values.served || !values.site)
  throw new Error(
    "pnpm rehearse --app <A's app folder> --served <B signed> --site http://127.0.0.1:<port>",
  );
const site = new URL(values.site);
if (site.protocol !== "http:" || site.hostname !== "127.0.0.1" || !site.port)
  throw new Error(
    `--site is the test builds' own server on 127.0.0.1 with a port, not ${values.site}`,
  );
const runs = values.runs.split(",").map(Number);
const platform = platformOf(process.platform, process.arch);
const files = LAYOUTS[process.platform].files;
const versionIn = async (path) => JSON.parse(await readFile(path, "utf8")).version;
const A = await versionIn(join(values.app, files, "package.json"));
const served = resolve(values.served);
const B = await versionIn(join(served, "updates", platform, "latest.json"));
/** The top-level names a restore leaves to their owners, Chromium's own
 * folder among them, which every start writes: never compared. */
const LEAVE = ["backups", "logs", "app", "home.lock", "processes.json", "electron"];
const DIE = { before: "die:before-header", after: "die:after-header" };
/** What the shell or the loader logs of a start that failed. */
const FAILED_START = /Matter could(?:n't| not) start[^\n]*/g;

// The test server, on 127.0.0.1 only, answering only while it is serving,
// and only with a file inside the served folder.
let serving = false;
const asked = [];
const server = createServer(async (request, response) => {
  try {
    const path = decodeURIComponent(new URL(request.url, values.site).pathname);
    asked.push(path);
    const file = resolve(served, `.${path}`);
    const found = file.startsWith(served + sep) && (await stat(file).catch(() => undefined));
    if (!serving || !found?.isFile()) {
      response.writeHead(serving ? 404 : 503).end();
      return;
    }
    const bytes = await readFile(file);
    response.writeHead(200, { "content-length": bytes.length }).end(bytes);
  } catch {
    if (!response.headersSent) response.writeHead(400);
    response.end();
  }
});
server.listen(Number(site.port), "127.0.0.1");
await once(server, "listening");

const work = await tempFolder("matter-rehearse-");
const app = join(work, "app");
const scratch = join(work, "scratch");
const evidence = join(work, "evidence");
await Promise.all([scratch, evidence, join(work, "homes")].map((folder) => mkdir(folder)));
const say = (line) => console.log(line);
say(`Rehearsing Matter ${A} updated to ${B} for ${platform} in ${work}`);
const endDisplay = await ownDisplay();

/** Starts Matter on `home`; what it prints goes to its own log in the evidence. */
async function start(home, label, env = {}) {
  insideTemp(home);
  const port = await freePort();
  const log = join(evidence, `${label}.log`);
  const set = Object.entries(env).map(([key, value]) => ` ${key}=${value}`);
  say(`  $ MATTER_HOME=${home}${set.join("")} ${executableOf(app)}`);
  const child = launch(app, { home, port, env, log, scratch });
  return { child, port, log, pid: child.pid };
}
const read = async (path) => (existsSync(path) ? readFile(path, "utf8") : "");
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const startRecord = (home, version) =>
  read(join(home, "app", version, "start.json")).then((text) => text.trim() || "none");
/** The home's own log, which the shell and the loader of every start write. */
const homeLog = (home) => read(join(home, "logs", "_matter.log"));
/** The `n`th failed start the home's log says from `offset` on. */
const nthFailure = async (home, offset, n) =>
  [...(await homeLog(home)).slice(offset).matchAll(FAILED_START)][n - 1]?.[0];
/** The one Matter running from the rehearsal's copy of A. */
const theMain = () =>
  waitFor(
    () => {
      const mains = mainsOf(app);
      return mains.length === 1 ? mains[0] : undefined;
    },
    "one Matter running",
    60_000,
    200,
  );
/** Quits every Matter running from the rehearsal's copy as a person's quit
 * does: a failed try's quit opens it again, so until none is left. One that
 * doesn't end when asked is ended by force, by its ID, and answered: that is a
 * finding, as a Matter must quit when asked. */
async function quitAll() {
  const forced = [];
  for (let round = 0; round < 10; round += 1) {
    const mains = mainsOf(app);
    if (!mains.length) return forced;
    for (const { pid } of mains)
      await quit(app, pid).catch(async () => {
        if (await forceEnd(app, pid)) forced.push(pid);
      });
    await delay(3_000);
  }
  return forced;
}

/** How long a box Matter shows may take to end once Matter is asked to quit. */
const BOX_MS = 60_000;

/**
 * Closes a box Matter shows (a failed start's, a refusal's) as the person's
 * quit does, over Matter's DevTools connection. Where that doesn't end it
 * within a minute, as a box may outlive a quit with no desktop to close it on,
 * the process is ended by force, by its ID, and that is said as a note: the
 * run's subject is what the next start does, and a Matter ended by force opens
 * nothing by itself. On macOS the box is modal, and holds the quit until it is
 * answered. A box whose process ended before the force came counts as quit.
 * Answers "quit" or "forced".
 */
async function closeBox(pid, what, checks) {
  try {
    await quit(app, pid, BOX_MS);
    return "quit";
  } catch (error) {
    if (!(await forceEnd(app, pid))) return "quit";
    checks.push([
      `${what} didn't end within a minute of Matter being asked to quit: ended by force, by its ID (${error instanceof Error ? error.message : String(error)})`,
      "note",
    ]);
    return "forced";
  }
}

/** The restoring notice, read while it shows on `port` (and pictured where
 * it can be), until Matter's window opens. */
function watchNotice(port, file) {
  const encoded = encodeURIComponent(RESTORING_NOTICE).slice(0, 40);
  let done = false;
  const seen = (async () => {
    while (!done) {
      const pages = await pagesOf(port);
      const notice = pages.find((page) => page.url.includes(encoded));
      if (notice)
        try {
          const text = await evaluate(notice, "document.body.innerText");
          const shown = await picture(notice, file);
          return { text, file: shown, screen: screen(file.replace(/\.png$/, "-screen.png")) };
        } catch {
          // Gone between the list and the read: the next list says what shows.
        }
      if (pages.some((page) => page.url === "app://matter/index.html")) return undefined;
      await delay(50);
    }
    return undefined;
  })();
  return { seen, stop: () => (done = true) };
}

/**
 * Starts Matter with B's switch at `point` and follows the loader: each of
 * B's two tries fails and shows its box, which is closed as the person's quit
 * closes it, and Matter opens again by itself, the second time on A. A box
 * ended by force opens nothing, so then the rehearsal opens Matter again, as
 * the person would; otherwise it follows the one start Matter makes itself.
 * `whileLastBox` runs while the second box shows. Returns each try's state
 * and the debugging port of the start that comes next.
 */
async function bFailsTwice(run, home, point, checks, whileLastBox) {
  const offset = (await homeLog(home)).length;
  const env = { MATTER_REHEARSAL_B: point };
  let { pid, port } = await start(home, `${run}-b`, env);
  const tries = [];
  for (const each of [1, 2]) {
    const line = await waitFor(
      () => nthFailure(home, offset, each),
      `B's try ${each} to fail`,
      600_000,
      200,
    );
    await delay(500);
    const box = screen(join(evidence, `${run}-b${each}-box.png`));
    const record = await json(join(home, "migrating.json"));
    const state = {
      line,
      box,
      record,
      header: (await json(join(home, "home.json"))).format,
      start: await startRecord(home, B),
      snapshot: hashOf(await treeOf(join(home, "backups", record.snapshot))),
    };
    tries.push(state);
    say(
      `  B's try ${each}: "${line}"; app/${B}/start.json ${state.start}; home.json format ${state.header}; migrating.json ${record.phase} by ${record.by}, snapshot ${record.snapshot}${box ? `; the box: ${box}` : ""}`,
    );
    if (each === 2 && whileLastBox) await whileLastBox(state);
    state.closed = await closeBox(pid, `B's box after its try ${each}`, checks);
    say(
      `  B's box after its try ${each}: ${state.closed === "quit" ? "Matter quit when asked, and opened again by itself" : "ended by force; the rehearsal opens Matter again"}`,
    );
    ({ pid, port } =
      state.closed === "forced"
        ? await start(home, `${run}-b${each}-again`, env)
        : await theMain());
  }
  return { tries, port };
}

/** A, opened by the loader after B's tries: its notice pictured, its window waited for, then quit. */
async function aAfter(run, home, port) {
  const notice = watchNotice(port, join(evidence, `${run}-restoring.png`));
  const updates = await opened(port, home, undefined, 600_000).finally(notice.stop);
  const pictured = await notice.seen;
  await quit(app, (await theMain()).pid);
  return { updates, pictured };
}

/** What every restore run checks once A put the home back. */
async function restoredChecks(before, tries, checks) {
  const { home } = before;
  const after = await treeOf(home, LEAVE);
  const changed = differences(before.tree, after);
  // Node's compile cache that B's processes kept in the home, for B's own code.
  const cached = [];
  for (const each of changed) {
    const path = each.match(/^added (cache\/compile\/.+)$/)?.[1];
    const bytes = path ? await readFile(join(home, path)) : undefined;
    if (bytes && [`app/${B}/code`, `app\\${B}\\code`].some((code) => bytes.includes(code)))
      cached.push(path);
  }
  const other = changed.filter((each) => !cached.some((path) => each === `added ${path}`));
  const snapshots = [];
  for (const each of tries)
    snapshots.push(
      hashOf(await treeOf(join(home, "backups", each.record.snapshot))) === each.snapshot,
    );
  const rows = await notesRows(home);
  const record = await startRecord(home, B);
  // Compared without the files the run may differ in, which the note names.
  const compared = new Map([...after].filter(([path]) => !cached.includes(path)));
  const [was, is] = [hashOf(before.tree), hashOf(compared)];
  const but = cached.length ? ", but for the file the next line names," : "";
  checks.push(
    [
      was === is
        ? `the home outside ${LEAVE.join(", ")} is byte for byte as before B${but} its tree's hash ${was} before and after`
        : `the home outside ${LEAVE.join(", ")} differs from before B${but} its tree's hash ${was} before, ${is} after`,
      was === is && other.length === 0,
      other.slice(0, 12).join("; "),
    ],
    ...(cached.length
      ? [
          [
            `the file it may differ in: outside its roots and before its commit, B's starts added Node's compile cache of B's own code, which the restore leaves: ${cached.join(", ")}`,
            "note",
          ],
        ]
      : []),
    [
      "home.json is A's format 7, byte for byte",
      (await read(join(home, "home.json"))) === before.homeJson,
    ],
    ["migrating.json is gone", !existsSync(join(home, "migrating.json"))],
    [
      `each snapshot B wrote is untouched: ${[...new Set(tries.map((each) => each.record.snapshot))].join(", ")}`,
      snapshots.every(Boolean),
    ],
    [
      `the row only the WAL held is back: ${JSON.stringify(rows)}`,
      rows.rows.includes(WAL_ROW) && rows.columns.join() === "id,text",
    ],
    [`the loader marked B bad: app/${B}/start.json ${record}`, record === '{"state":"bad"}'],
  );
}

/** A's server's program alone on `home`, as package-check starts it: what it says first. */
async function serverAlone(home) {
  const filesOf = join(app, files);
  const values = serverAloneStart({ home, root: filesOf, node: executableOf(app), version: A });
  const child = fork(
    join(filesOf, "dist", "desktop", "server-process.mjs"),
    [JSON.stringify(values)],
    {
      execPath: executableOf(app),
      execArgv: [],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    },
  );
  const [said] = await Promise.race([
    once(child, "message"),
    delay(60_000).then(() => [{ type: "silent" }]),
  ]);
  if (child.connected) child.disconnect();
  await Promise.race([once(child, "exit"), delay(10_000)]);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  return said;
}

/** What Settings → About says of Matter's own update, as an agent reads it. */
const updateWords = async (home) =>
  JSON.parse((await tool(home, "matter_computers"))[0].text).updates;

const report = [];
/** Runs one case, recording its checks; a throw is its failure, said with why. */
async function run(number, title, body) {
  if (!runs.includes(number)) return;
  say(`\nRun ${number}: ${title}`);
  const checks = [];
  try {
    await quitAll();
    await body(checks);
  } catch (error) {
    checks.push([`ran to its end: ${error instanceof Error ? error.stack : error}`, false]);
  }
  const left = await quitAll();
  if (left.length)
    checks.push([
      `Matter ${left.join(", ")} still ran at the run's end and didn't quit when asked: ended by force`,
      false,
    ]);
  serving = false;
  if (existsSync(HOME)) await rename(HOME, join(work, "homes", `run${number}`));
  for (const [what, ok, detail] of checks)
    say(
      `  ${ok === "note" ? "note" : ok ? "ok  " : "FAIL"} ${what}${detail ? ` (${detail})` : ""}`,
    );
  const pass = checks.length > 0 && checks.every(([, ok]) => ok);
  report.push({ number, title, pass });
  say(`  Run ${number}: ${pass ? "PASS" : "FAIL"}`);
}

/** Every start's home, at one path: what A writes there that names its own
 * path (its launchers, `mcp.json`, the kit's links) stays the same from run to run. */
const HOME = join(work, "homes", "home");
/** A copy of `from` at the home's path for a run, with its tree and header as they were. */
async function homeFor(from) {
  await rm(HOME, { recursive: true, force: true });
  const home = await copyHome(from, HOME);
  return { home, tree: await treeOf(home, LEAVE), homeJson: await read(join(home, "home.json")) };
}

/** Starts A on `home`, waits until B is downloaded and ready, and answers what it says. */
async function aDownloadsB(home, label) {
  serving = true;
  asked.length = 0;
  const a = await start(home, label);
  await opened(a.port, home, a.child, 600_000);
  const ready = await waitFor(
    async () => {
      const words = await updateWords(home);
      return words.includes(`${B} is ready`) && words;
    },
    "B downloaded",
    600_000,
    1_000,
  );
  return { ...a, ready };
}

try {
  await cp(values.app, app, { recursive: true, verbatimSymlinks: true });
  // The home A makes its own: real-looking data, A started on it once with
  // nothing served and its kit made, then quit. A second start must change
  // nothing a restore is compared on.
  const base = join(work, "homes", "base");
  await makeHome(HOME, { attachmentsMiB: 64 });
  for (const round of ["base-first", "base-again"]) {
    const before = await treeOf(HOME, LEAVE);
    const { port, pid, child } = await start(HOME, round);
    say(`  ${await opened(port, HOME, child, 600_000)}`);
    await waitFor(
      async () => JSON.parse((await tool(HOME, "matter_quarks"))[0].text).kit === undefined,
      "Matter's kit",
      900_000,
      1_000,
    );
    await quit(app, pid);
    const changed = differences(before, await treeOf(HOME, LEAVE));
    if (round === "base-again")
      say(
        `  A's second start changed ${changed.length ? changed.slice(0, 12).join("; ") : "nothing"} outside ${LEAVE.join(", ")}`,
      );
  }
  await rename(HOME, base);
  // A, with B served, downloads it: the home every failure run starts from.
  const downloaded = join(work, "homes", "downloaded");
  if (runs.some((each) => each > 1)) {
    await homeFor(base);
    const { pid, ready } = await aDownloadsB(HOME, "downloaded");
    say(`  ${ready}`);
    await quit(app, pid);
    serving = false;
    await rename(HOME, downloaded);
  }

  await run(
    1,
    "B good: A downloads B and restarts into it; B migrates, commits and opens",
    async (checks) => {
      const { home } = await homeFor(base);
      const notes = await read(join(home, NOTES, "notes.json"));
      const a = await aDownloadsB(home, "run1-a");
      checks.push([
        `A found B on the test server and downloaded it: "${a.ready}" (it asked for ${[...new Set(asked)].join(", ")})`,
        true,
      ]);
      // The person's press: the mark's menu, then Review (or Restart on older releases).
      const page = await mainPage(a.port);
      await evaluate(page, "document.querySelector('.nucleus-mark').click()");
      await delay(500);
      const menuShown = await picture(page, join(evidence, "run1-menu.png"));
      const pressed = await waitFor(
        () =>
          evaluate(
            page,
            "(() => { const b = [...document.querySelectorAll('button')].find((each) => each.textContent.trim() === 'Review' || each.textContent.trim() === 'Restart'); if (!b) return undefined; b.click(); return b.textContent.trim(); })()",
          ),
        "the Review or Restart button",
        10_000,
      );
      checks.push([
        `${pressed} was pressed in the mark's menu${menuShown ? ` (${menuShown})` : ""}`,
        Boolean(pressed),
      ]);
      // In the Updates sheet, leave only this computer's Matter row ticked and
      // start the update (falling back to Restart now / Update for older builds).
      const sheet = new Set();
      await waitFor(
        async () => {
          if (!mainsOf(app).some((each) => each.pid === a.pid)) return true;
          const pressed = await evaluate(
            page,
            `(() => {
              const sheet = document.querySelector('[role=dialog]');
              if (!sheet) return undefined;
              let changed = false;
              for (const section of sheet.querySelectorAll('section')) {
                const here = section.textContent?.includes('This computer');
                for (const label of section.querySelectorAll('label')) {
                  const box = label.querySelector('input[type=checkbox]');
                  if (!box || box.disabled) continue;
                  const keep = Boolean(here && /^\\s*Matter\\b/.test(label.textContent ?? ''));
                  if (box.checked !== keep) {
                    box.click();
                    changed = true;
                  }
                }
              }
              if (changed) return undefined;
              for (const b of sheet.querySelectorAll('button')) {
                const text = b.textContent?.trim() ?? '';
                if (b.disabled) continue;
                if (text === 'Restart now' || text === 'Update' || text === 'Update everything' || /^Update \\d+$/.test(text)) {
                  b.click();
                  return text;
                }
              }
              return undefined;
            })()`,
          ).catch(() => undefined);
          if (pressed) sheet.add(pressed);
          return undefined;
        },
        "A to quit",
        120_000,
        1_000,
      );
      if (sheet.size)
        checks.push([
          `Restart asked first which computers to update, as other computers are added: pressed ${[...sheet].join(", then ")}`,
          "note",
        ]);
      await theMain();
      const updates = await opened(a.port, home, undefined, 600_000);
      checks.push([`B runs after the restart: "${updates}"`, updates.startsWith(`Matter ${B}.`)]);
      await picture(await mainPage(a.port), join(evidence, "run1-b.png"));
      const gone = await waitFor(
        () => !existsSync(join(home, "migrating.json")),
        "the committed record to go",
        30_000,
      ).catch(() => false);
      const names = await readdir(join(home, "backups"));
      const valid = await Effect.runPromiseExit(validateSnapshot(home, names[0] ?? "none", 7));
      const rows = await notesRows(home);
      const view = await read(join(home, "view-preferences.json"));
      checks.push(
        [
          `home.json says ${(await read(join(home, "home.json"))).replace(/\s+/g, "")}`,
          (await json(join(home, "home.json"))).format === 8,
        ],
        [
          `the settings file has its new shape: ${view.replace(/\s+/g, "")}`,
          JSON.parse(view).version === 8,
        ],
        [
          "the file that was absent exists: search-index.json",
          existsSync(join(home, "search-index.json")),
        ],
        [
          "the quark's notes moved to v8/notes.json, byte for byte",
          !existsSync(join(home, NOTES, "notes.json")) &&
            (await read(join(home, NOTES, "v8", "notes.json"))) === notes,
        ],
        [
          `the database changed, its WAL's row kept and the WAL gone: ${JSON.stringify(rows)}`,
          rows.columns.includes("format") &&
            rows.rows.includes(WAL_ROW) &&
            !existsSync(join(home, NOTES, "notes.db-wal")),
        ],
        [
          `B's start record is good: ${await startRecord(home, B)}`,
          (await startRecord(home, B)) === '{"state":"good"}',
        ],
        [
          `migrating.json went once B's good start was on disk: ${gone ? "gone" : "still there"}`,
          gone,
        ],
        [
          `its snapshot stays, and A's restorer reads it as valid: backups/${names.join(", ")} (${valid._tag})`,
          names.length === 1 && valid._tag === "Success",
        ],
      );
      const forced = await quitAll();
      checks.push([
        `B quit when asked${forced.length ? `: no, ${forced.join(", ")} ended by force` : ""}`,
        forced.length === 0,
      ]);
      // A's own server against the home B left: refused, read-only.
      const whole = hashOf(await treeOf(home, ["logs"]));
      const said = await serverAlone(home);
      checks.push(
        [
          `A's server refuses the home: ${said.problem?.code}: ${said.problem?.message} ${said.problem?.guidance}`,
          said.type === "failed" && said.problem?.code === "HOME_FORMAT_MISMATCH",
        ],
        ["and changes nothing in it", hashOf(await treeOf(home, ["logs"])) === whole],
      );
    },
  );

  for (const [number, point, title] of [
    [2, DIE.before, "B dies before the header rises, at both its tries; A restores and opens"],
    [
      3,
      DIE.after,
      "B dies after the header rose, before its commit, at both its tries; A restores and opens",
    ],
  ])
    await run(number, title, async (checks) => {
      const before = await homeFor(downloaded);
      const { tries, port } = await bFailsTwice(`run${number}`, before.home, point, checks);
      checks.push([
        `B's two tries died ${point.split(":")[1]}: home.json format ${tries.map((each) => each.header).join(" then ")}, its start record ${tries.map((each) => each.start).join(" then ")}`,
        tries.every((each) => each.header === (point === DIE.before ? 7 : 8)) &&
          tries[1].start === '{"state":"trying","tries":2}',
      ]);
      const { updates, pictured } = await aAfter(`run${number}`, before.home, port);
      checks.push(
        [`Matter opened A by itself: "${updates}"`, updates.startsWith(`Matter ${A}.`)],
        [
          pictured
            ? `the notice showed while A restored: "${pictured.text}"${pictured.file ? ` (${pictured.file})` : ""}`
            : "the restore was over before its notice could be read (run 4 reads it)",
          true,
        ],
      );
      await restoredChecks(before, tries, checks);
    });

  await run(
    4,
    "A's server is killed midway through a restore of a large tree; Matter started again finishes it",
    async (checks) => {
      const { home: large } = await homeFor(downloaded);
      const attachments = join(large, NOTES, "attachments");
      const count = Number(values["large-mib"]);
      for (let i = 64; i < count; i += 1)
        await writeFile(
          join(attachments, `${String(i).padStart(5, "0")}.bin`),
          randomBytes(1 << 20),
        );
      const before = {
        home: large,
        tree: await treeOf(large, LEAVE),
        homeJson: await read(join(large, "home.json")),
      };
      const offset = (await homeLog(large)).length;
      const { tries, port } = await bFailsTwice("run4", large, DIE.before, checks);
      const notice = watchNotice(port, join(evidence, "run4-restoring.png"));
      // The notice watcher stops however the wait ends, a timeout included.
      const { midway, main, serverPid, killed } = await waitFor(
        async () => {
          const back = existsSync(attachments)
            ? (await readdir(attachments)).filter((name) => name.endsWith(".bin")).length
            : 0;
          return back > 0 && back < count && existsSync(join(large, "migrating.json"))
            ? back
            : undefined;
        },
        "the restore to be midway",
        600_000,
        20,
      )
        .then(async (midway) => {
          const { pid: main } = await theMain();
          const serverPid = serverOf(app, main)?.pid;
          return {
            midway,
            main,
            serverPid,
            killed: serverPid !== undefined && kill(serverPid, "server-process.mjs"),
          };
        })
        .finally(notice.stop);
      const pictured = await notice.seen;
      checks.push(
        [
          `A's server (${serverPid}) was killed with ${midway} of ${count} attachments back`,
          killed,
        ],
        [
          pictured
            ? `the notice showed while A restored: "${pictured.text}"${[
                pictured.file,
                pictured.screen,
              ]
                .filter(Boolean)
                .map((each) => ` (${each})`)
                .join("")}`
            : "the notice wasn't seen while A restored",
          pictured?.text?.includes(RESTORING_NOTICE.slice(0, 30)) === true,
        ],
      );
      const line = await waitFor(
        () => nthFailure(large, offset, 3),
        "A's start to fail",
        60_000,
        200,
      );
      const box = screen(join(evidence, "run4-a-box.png"));
      await closeBox(main, "A's box after its server was killed", checks);
      checks.push([
        `that start failed ("${line}"${box ? `, ${box}` : ""}) and the migration still reads pending`,
        existsSync(join(large, "migrating.json")),
      ]);
      const again = await start(large, "run4-again");
      const updates = await opened(again.port, large, again.child, 600_000);
      await quit(app, again.pid);
      checks.push([`Matter started again opens: "${updates}"`, updates.startsWith(`Matter ${A}.`)]);
      await restoredChecks(before, tries, checks);
      await rm(large, { recursive: true, force: true });
    },
  );

  await run(
    5,
    "the backup is gone after B died: A refuses with both paths and Get Matter, changing nothing",
    async (checks) => {
      const { home } = await homeFor(downloaded);
      let snapshot;
      let atBox;
      let logAtBox;
      const { tries } = await bFailsTwice("run5", home, DIE.before, checks, async (last) => {
        snapshot = join(home, "backups", last.record.snapshot);
        await rm(snapshot, { recursive: true });
        say(`  removed ${snapshot} while B's second box showed`);
        // Chromium holds some of its own files open while B's box shows.
        atBox = await treeOf(home, ["electron"]);
        logAtBox = (await homeLog(home)).length;
      });
      // The start after B's second box (Matter's own once the box quit, else
      // the rehearsal's): refused, in a box.
      const opener =
        tries[1].closed === "quit" ? "Matter opened by itself" : "the rehearsal opened";
      const { pid: refusing } = await theMain();
      await delay(3_000);
      const box = screen(join(evidence, "run5-refusal.png"));
      await closeBox(refusing, "The refusal's box", checks);
      const sinceBox = differences(atBox, await treeOf(home, ["electron"]));
      const loggedSince = (await homeLog(home)).slice(logAtBox).trim();
      // A start of the rehearsal's own, whose words it reads: the same refusal.
      const before = await treeOf(home);
      const own = await start(home, "run5-again");
      const said = await waitFor(
        async () =>
          (await read(own.log)).match(
            /\[matter\] Matter could(?:n't| not) start[^\n]*\n?[^\n]*/,
          )?.[0],
        "the refusal's words",
        60_000,
        200,
      );
      await delay(1_000);
      const again = screen(join(evidence, "run5-refusal-again.png"));
      await closeBox(own.pid, "The second refusal's box", checks);
      const changed = differences(before, await treeOf(home));
      checks.push(
        [
          `from B's second box to the refusal ${opener}, outside Chromium's own electron/, only B's own quit wrote (${sinceBox.join("; ") || "nothing"}; the home's log gained "${loggedSince.replace(/\s+/g, " ") || "nothing"}")`,
          sinceBox.every((each) => each === "changed logs/_matter.log") &&
            !/could(?:n't| not) start/.test(loggedSince),
        ],
        [
          `the refusal names the home and the backup: "${said.replace(/\n/g, " ")}"`,
          said.includes(home) && said.includes(snapshot),
        ],
        [
          `its box offers Get Matter beside Quit: read from the pictures (${[box, again].filter(Boolean).join(", ") || "none on this system"})`,
          "note",
        ],
        [
          `a refused start changes nothing in the whole home: ${changed.join("; ") || "nothing changed"}`,
          changed.length === 0,
        ],
        [`B's start record stays as its tries left it: ${await startRecord(home, B)}`, "note"],
      );
    },
  );

  await run(6, "after a restore, does A offer B again and loop?", async (checks) => {
    const { home } = await homeFor(downloaded);
    serving = true;
    asked.length = 0;
    const { port } = await bFailsTwice("run6", home, DIE.before, checks);
    const first = await opened(port, home, undefined, 600_000);
    const lines = new Set([first]);
    for (let i = 0; i < 20; i += 1) {
      lines.add(await updateWords(home));
      await delay(1_000);
    }
    const page = await mainPage(port);
    await evaluate(page, "document.querySelector('.nucleus-mark').click()");
    await delay(1_000);
    const menu = await evaluate(page, "document.querySelector('[role=menu]')?.innerText ?? ''");
    const shown = await picture(page, join(evidence, "run6-menu.png"));
    // Settings → About, opened by its shortcut, as the person reads it;
    // then its Check for updates, pressed as the person would.
    const mac = process.platform === "darwin";
    await press(page, { key: "Escape", code: "Escape", keyCode: 27 });
    await press(page, { key: ",", code: "Comma", keyCode: 188 }, mac ? 4 : 2);
    const button = (label) =>
      `(() => { const b = [...document.querySelectorAll('button')].find((each) => each.textContent.trim() === ${JSON.stringify(label)}); if (!b) return undefined; b.click(); return true; })()`;
    await waitFor(() => evaluate(page, button("About")), "Settings' About page", 10_000).catch(
      () => undefined,
    );
    const checked = await waitFor(
      () => evaluate(page, button("Check for updates")),
      "Check for updates",
      10_000,
    ).catch(() => false);
    await delay(5_000);
    lines.add(await updateWords(home));
    const settings = await waitFor(
      () =>
        evaluate(
          page,
          '(() => { const text = document.body.innerText; const at = text.indexOf("didn\'t start"); return at < 0 ? undefined : text.slice(Math.max(0, at - 30), at + 110); })()',
        ),
      "Settings",
      10_000,
    ).catch(() => undefined);
    const general = await picture(page, join(evidence, "run6-settings.png"));
    const offered = /Restart/.test(menu) || [...lines].some((line) => line.includes("is ready"));
    const fetched = [...new Set(asked)];
    checks.push(
      [
        `Settings → About's words over 20 s and after its Check for updates (${checked ? "pressed" : "not found"}): ${[...lines].map((line) => `"${line}"`).join(", ")}`,
        [...lines].some((line) => line.includes(`${B} didn't start`)),
      ],
      [
        `the mark's menu${shown ? ` (${shown})` : ""}: "${menu.replace(/\s+/g, " ").slice(0, 300)}"`,
        true,
      ],
      [
        settings
          ? `Settings → About${general ? ` (${general})` : ""}: "…${settings.replace(/\s+/g, " ")}…"`
          : `Settings didn't open by its shortcut here${general ? ` (${general})` : ""}`,
        "note",
      ],
      [
        `A offers B again: ${offered ? "yes" : "no"}; what A asked the server for after B's tries: ${fetched.join(", ") || "nothing"}`,
        // A's own quarks may fetch theirs from the same server: only an update's archive is B's.
        !offered &&
          !fetched.some((path) => path.startsWith("/updates/") && path.endsWith(".tar.gz")),
      ],
      [
        `the loader's record of B: app/${B}/start.json ${await startRecord(home, B)}, and only A runs`,
        (await startRecord(home, B)) === '{"state":"bad"}' && mainsOf(app).length === 1,
      ],
    );
  });
} finally {
  const left = await quitAll();
  if (left.length)
    say(`Matter ${left.join(", ")} didn't quit when asked at the end: ended by force`);
  server.close();
  await endDisplay();
  say("\n| Run | What | Result |\n| --- | --- | --- |");
  for (const each of report)
    say(`| ${each.number} | ${each.title} | ${each.pass ? "PASS" : "FAIL"} |`);
  if (values.keep) say(`\nKept ${work}: its evidence/ holds each start's log and the pictures.`);
  else await rm(work, { recursive: true, force: true });
}
process.exitCode = report.length && report.every((each) => each.pass) ? 0 : 1;
