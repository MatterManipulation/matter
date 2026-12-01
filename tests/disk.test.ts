import { expect, test } from "vitest";
import { APP_SERVED, browserStart } from "../src/contract/start.ts";
import { diskPathOf, fileUrl } from "../src/sdk/disk.ts";

const back = (path: string, platform: string) =>
  diskPathOf(new URL(fileUrl(APP_SERVED.files, path)).pathname, platform);

test("a file's link is where the page's start serves files: the app's own origin, or a path of a browser page's", () => {
  const path = "/Users/ada/Report 2026.pdf";
  expect(fileUrl(APP_SERVED.files, path)).toBe("app://files/%2FUsers%2Fada%2FReport%202026.pdf");
  const paired = browserStart(new URL("https://mac.example.ts.net:8443/index.html"), "iPhone");
  expect(fileUrl(paired.served.files, path)).toBe(
    "https://mac.example.ts.net:8443/files/%2FUsers%2Fada%2FReport%202026.pdf",
  );
});

test("a file's link names exactly that file on every system", () => {
  for (const path of ["/Users/ada/Report 2026.pdf", "/tmp/é#?%&.png", "/tmp/a\\b.pdf"])
    expect(back(path, "darwin")).toBe(path);
  for (const path of ["C:\\Users\\ada\\Report 2026.pdf", "D:/photos/#1 é.jpg"])
    expect(back(path, "win32")).toBe(path);
});

test("anything but a link to an absolute path on disk names no file", () => {
  expect(diskPathOf("/Users/ada/x.pdf", "darwin")).toBeNull();
  expect(back("/x\0.pdf", "darwin")).toBeNull();
  expect(diskPathOf("/%E0%A4%A", "darwin")).toBeNull();
  // A network share never: reaching one hands it the person's Windows credentials.
  for (const path of ["relative/x.pdf", "C:relative.pdf", "\\\\server\\share\\plans.pdf"])
    expect(back(path, "win32")).toBeNull();
  expect(back("C:\\x.pdf", "darwin")).toBeNull();
});
