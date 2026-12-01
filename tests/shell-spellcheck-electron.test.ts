import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { describe, expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { groupLeader, groupOf } from "../src/process-group.ts";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

const drawable = process.platform !== "linux" || !!process.env.DISPLAY;
const electron = createRequire(import.meta.url)("electron") as string;
const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];

interface ProbeResult {
  readonly sessions: readonly {
    readonly label: string;
    readonly enabled: boolean;
    readonly languages: readonly string[];
  }[];
  readonly downloadBegins: readonly string[];
  readonly dictionaryRequests: readonly string[];
  readonly typed: readonly string[];
}

describe.skipIf(!drawable)("shell spellcheck in Electron", () => {
  test("every Matter session keeps spellcheck off and issues zero dictionary requests", async () => {
    const dir = await tempFolder("shell-spellcheck-electron");
    const entry = join(dir, "probe.ts");
    const bundle = join(dir, "probe.cjs");
    const netLogPath = join(dir, "net-log.json");
    const userData = join(dir, "user-data");
    const resultPath = join(dir, "result.json");

    const spellcheckMod = resolve("src/shell/spellcheck.ts");
    const webRulesMod = resolve("src/shell/web-rules.ts");
    const pageRulesMod = resolve("src/shell/page-rules.ts");
    const pagesSdkMod = resolve("src/sdk/pages.ts");
    const loopbackSdkMod = resolve("src/sdk/loopback.ts");

    await writeFile(
      entry,
      `
import { writeFileSync } from "node:fs";
import { app, BrowserWindow, session } from "electron";
import { loopbackPartition } from ${JSON.stringify(loopbackSdkMod)};
import { PAGES_PARTITION } from ${JSON.stringify(pagesSdkMod)};
import { PAGE_PREFERENCES } from ${JSON.stringify(pageRulesMod)};
import { disableSpellcheck } from ${JSON.stringify(spellcheckMod)};
import { partitionOf, surfacePreferences } from ${JSON.stringify(webRulesMod)};

app.setPath("userData", ${JSON.stringify(userData)});

const downloadBegins: string[] = [];
const dictionaryRequests: string[] = [];
const observed = new Set<Electron.Session>();

function watchSession(created: Electron.Session) {
  if (observed.has(created)) return;
  observed.add(created);
  created.on("spellcheck-dictionary-download-begin", (_event, languageCode) => {
    downloadBegins.push(languageCode);
  });
  created.webRequest.onBeforeRequest((details, callback) => {
    if (/gvt1\\.com|google\\.com|\\.bdic/i.test(details.url)) {
      dictionaryRequests.push(details.url);
    }
    callback({});
  });
}

// Register the exact Matter startup seam before ready, then observe every created session.
disableSpellcheck(app, () => session.defaultSession);
app.on("session-created", (created) => watchSession(created));

async function typeIntoTextarea(win: BrowserWindow): Promise<string> {
  await win.loadURL(
    "data:text/html," +
      encodeURIComponent(
        '<!doctype html><body><textarea id="t" spellcheck="true" autofocus></textarea></body>',
      ),
  );
  await win.webContents.executeJavaScript('document.getElementById("t").focus();');
  for (const keyCode of ["t", "e", "h", " ", "m", "i", "s", "p", "e", "l", " "]) {
    win.webContents.sendInputEvent({ type: "char", keyCode });
  }
  await new Promise((done) => setTimeout(done, 250));
  return (await win.webContents.executeJavaScript('document.getElementById("t").value')) as string;
}

void app.whenReady().then(async () => {
  try {
    const webPartition = partitionOf("inst-test", {
      id: "6f1c2a1e-6c5a-4a8e-9f3e-0d6c1d2b3a4f",
      kind: "persistent",
    });
    const loopback = loopbackPartition("comp-test");

    const defaultSess = session.defaultSession;
    const webSess = session.fromPartition(webPartition);
    const pagesSess = session.fromPartition(PAGES_PARTITION);
    const recorderSess = session.fromPartition("matter-recorder");
    const loopbackSess = session.fromPartition(loopback);

    for (const each of [defaultSess, webSess, pagesSess, recorderSess, loopbackSess]) {
      watchSession(each);
    }

    const mainWin = new BrowserWindow({
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    const webWin = new BrowserWindow({
      show: false,
      webPreferences: { ...surfacePreferences(webPartition) },
    });
    const pageWin = new BrowserWindow({
      show: false,
      webPreferences: { ...PAGE_PREFERENCES },
    });

    const typed = [await typeIntoTextarea(mainWin), await typeIntoTextarea(webWin)];

    // Allow any asynchronous Chromium dictionary fetch to surface before flushing.
    await new Promise((done) => setTimeout(done, 400));

    const result = {
      sessions: [
        {
          label: "default",
          enabled: defaultSess.isSpellCheckerEnabled(),
          languages: defaultSess.getSpellCheckerLanguages(),
        },
        {
          label: "web-surface",
          enabled: webSess.isSpellCheckerEnabled(),
          languages: webSess.getSpellCheckerLanguages(),
        },
        {
          label: "pages",
          enabled: pagesSess.isSpellCheckerEnabled(),
          languages: pagesSess.getSpellCheckerLanguages(),
        },
        {
          label: "recorder",
          enabled: recorderSess.isSpellCheckerEnabled(),
          languages: recorderSess.getSpellCheckerLanguages(),
        },
        {
          label: "loopback",
          enabled: loopbackSess.isSpellCheckerEnabled(),
          languages: loopbackSess.getSpellCheckerLanguages(),
        },
      ],
      downloadBegins,
      dictionaryRequests,
      typed,
    };

    writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify(result, null, 2));
    mainWin.destroy();
    webWin.destroy();
    pageWin.destroy();
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
`,
    );

    await build({
      entryPoints: [entry],
      outfile: bundle,
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
    });

    const child = spawn(electron, [...sandbox, `--log-net-log=${netLogPath}`, bundle], {
      ...groupLeader,
      stdio: ["ignore", "pipe", "pipe"],
      env: programEnv(process.env, { HOME: dir, SHELL: "/bin/sh" }),
    });
    const group = groupOf(child);
    onTestFinished(async () => {
      if (child.exitCode === null && child.signalCode === null) await group.kill();
    });

    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.stdout?.resume();

    const code = await new Promise<number | null>((done) => child.once("exit", done));
    expect(code, `Electron probe failed: ${stderr}`).toBe(0);

    const probe = JSON.parse(await readFile(resultPath, "utf8")) as ProbeResult;
    for (const item of probe.sessions) {
      expect(item.enabled, `${item.label} spellcheck must be off`).toBe(false);
      if (process.platform !== "darwin") {
        expect(item.languages, `${item.label} spellcheck languages must be empty`).toEqual([]);
      }
    }
    expect(probe.sessions.map((item) => item.label)).toEqual([
      "default",
      "web-surface",
      "pages",
      "recorder",
      "loopback",
    ]);
    expect(probe.typed).toEqual(["teh mispel ", "teh mispel "]);
    expect(probe.downloadBegins).toEqual([]);
    expect(probe.dictionaryRequests).toEqual([]);

    const netLog = await readFile(netLogPath, "utf8");
    expect(netLog).not.toMatch(/gvt1\.com|google\.com|\.bdic/i);
  });
});
