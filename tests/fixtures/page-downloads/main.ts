// Matter's page in Electron, under its own `app` scheme, saving a copy as the
// file sheet does: a blob link clicked with the file's name. SCENARIO "bare"
// leaves the download to Electron and says what it did; "saved" sets
// Matter's handler (`savePageDownloads`) on the page's session; "frame" sets
// it too, but the page only shows a file in a frame, served as the server
// serves a file from the disk (`disk-file.ts`), and the file starts a
// download of its own.
import { join } from "node:path";
import { app, BrowserWindow, type DownloadItem, protocol, session } from "electron";
import type { PageSaved } from "../../../src/sdk/desktop.ts";
import { savePageDownloads } from "../../../src/shell/page-downloads.ts";

protocol.registerSchemesAsPrivileged([
  {
    scheme: "app",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

const PAGE = `<!doctype html><title>Matter</title><script>
  const copy = URL.createObjectURL(new Blob(["zip bytes"]));
  const link = document.createElement("a");
  link.href = copy;
  link.download = "bundle.zip";
  link.click();
</script>`;

/** A page that only shows a file, in a frame, as the file sheet does. */
const FRAMED = `<!doctype html><title>Matter</title><iframe src="app://files/evil.html"></iframe>`;
/** The file: it starts a download as it loads, of a blob its own origin made. */
const FILE = `<!doctype html><script>
  const copy = URL.createObjectURL(new Blob(["not asked for"]));
  const link = document.createElement("a");
  link.href = copy;
  link.download = "evil.zip";
  link.click();
</script>`;
/** What a file from the disk is served under (`disk-file.ts`). */
const SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads";

const done = (result: object) => {
  process.stdout.write(`${JSON.stringify(result)}\n`);
  app.exit(0);
};

void app.whenReady().then(async () => {
  const scenario = process.env.SCENARIO;
  protocol.handle("app", (request) =>
    new URL(request.url).host === "files"
      ? new Response(FILE, {
          headers: { "content-type": "text/html", "content-security-policy": SANDBOX },
        })
      : new Response(scenario === "frame" ? FRAMED : PAGE, {
          headers: { "content-type": "text/html" },
        }),
  );
  const window = new BrowserWindow({ show: false });
  const downloads = join(process.env.HOME_DIR ?? "", "Downloads");
  if (scenario === "saved" || scenario === "frame") {
    savePageDownloads(
      session.defaultSession,
      window.webContents,
      () => downloads,
      (saved: PageSaved) => done({ saved }),
    );
    // Nothing said where it went within the time: nothing was saved.
    setTimeout(() => done({ saved: null }), 6_000);
  } else {
    let started: DownloadItem | undefined;
    session.defaultSession.on("will-download", (_event, item) => {
      started = item;
    });
    setTimeout(
      () =>
        done({
          started: started !== undefined,
          state: started?.getState(),
          savePath: started?.getSavePath() ?? "",
        }),
      4_000,
    );
  }
  await window.loadURL("app://matter/index.html");
});
