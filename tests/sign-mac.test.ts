import { EventEmitter } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  type CancellationLike,
  isTransientMacSignError,
  type MacSignOptions,
  runMacSign,
  shouldSkipMacSign,
  verifyDeveloperIdSigned,
} from "../scripts/sign-mac.ts";
import { tempFolder } from "./temp-folder.ts";

function macho64LE(filetype: number): Buffer {
  const buf = Buffer.alloc(32);
  buf.writeUInt32BE(0xcffaedfe, 0);
  buf.writeUInt32LE(filetype, 12);
  return buf;
}

class FakeCancellationToken extends EventEmitter implements CancellationLike {
  cancelled = false;
  cancel() {
    if (this.cancelled) return;
    this.cancelled = true;
    this.emit("cancel");
  }
}

test("shouldSkipMacSign keeps Mach-O files and bundles, skips non-Mach-O assets, and honors prevIgnore", async () => {
  const dir = await tempFolder("sign-mac-filter");
  const appDir = join(dir, "Matter.app");
  const frameworkDir = join(appDir, "Contents", "Frameworks", "Electron Framework.framework");
  const resourcesDir = join(appDir, "Contents", "Resources", "app");
  await mkdir(frameworkDir, { recursive: true });
  await mkdir(resourcesDir, { recursive: true });

  const machoAddon = join(resourcesDir, "pty.node");
  const machoExec = join(resourcesDir, "spawn-helper");
  const jsonTable = join(resourcesDir, "big5-added.json");
  const kitArchive = join(resourcesDir, "kit.tgz");
  const winExe = join(resourcesDir, "tool.exe");
  const ignoredAddon = join(resourcesDir, "ignored.node");

  await writeFile(machoAddon, macho64LE(8));
  await writeFile(machoExec, macho64LE(2), { mode: 0o755 });
  await writeFile(jsonTable, Buffer.from([0x7b, 0x22, 0x80, 0x81, 0x82, 0x83, 0x00, 0x7d]));
  await writeFile(kitArchive, Buffer.from([0x1f, 0x8b, 0x08, 0x00, ...new Array(24).fill(0)]));
  await writeFile(
    winExe,
    Buffer.from("MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00\xff\xff\x00\x00"),
  );
  await writeFile(ignoredAddon, macho64LE(8));

  const prevIgnore = (filePath: string) => filePath.endsWith("ignored.node");

  expect(shouldSkipMacSign(appDir, appDir, prevIgnore)).toBe(false);
  expect(shouldSkipMacSign(frameworkDir, appDir, prevIgnore)).toBe(false);
  expect(shouldSkipMacSign(machoAddon, appDir, prevIgnore)).toBe(false);
  expect(shouldSkipMacSign(machoExec, appDir, prevIgnore)).toBe(false);

  expect(shouldSkipMacSign(jsonTable, appDir, prevIgnore)).toBe(true);
  expect(shouldSkipMacSign(kitArchive, appDir, prevIgnore)).toBe(true);
  expect(shouldSkipMacSign(winExe, appDir, prevIgnore)).toBe(true);
  expect(shouldSkipMacSign(ignoredAddon, appDir, prevIgnore)).toBe(true);
});

test("isTransientMacSignError ignores --timestamp in the codesign command line", () => {
  const permanent = Object.assign(
    new Error(
      "Command failed: codesign --sign ABC --force --timestamp --options runtime --entitlements bad.plist Matter.app\nMatter.app: invalid entitlements",
    ),
    { stderr: "Matter.app: invalid entitlements\n" },
  );
  expect(isTransientMacSignError(permanent)).toBe(false);

  const permanentNoStderr = new Error(
    "Command failed: codesign --sign ABC --force --timestamp --options runtime Matter.app\nMatter.app: invalid entitlements",
  );
  expect(isTransientMacSignError(permanentNoStderr)).toBe(false);

  const transient = Object.assign(
    new Error(
      "Command failed: codesign --sign ABC --force --timestamp --options runtime Matter.app\nMatter.app: The timestamp service is not available.",
    ),
    { stderr: "Matter.app: The timestamp service is not available.\n" },
  );
  expect(isTransientMacSignError(transient)).toBe(true);
});

test("runMacSign retries transient TSA failures and fails immediately on permanent codesign errors", async () => {
  const dir = await tempFolder("sign-mac-retry");
  const appDir = join(dir, "Matter.app");
  await mkdir(appDir, { recursive: true });
  const addon = join(appDir, "addon.node");
  const json = join(appDir, "table.json");
  await writeFile(addon, macho64LE(8));
  await writeFile(json, '{"hello":"world"}');

  let attempts = 0;
  let passedAddon = false;
  let skippedJson = false;
  await runMacSign(
    { app: appDir },
    {
      retryDelayMs: 1,
      maxAttempts: 3,
      signAsync: async (opts: MacSignOptions) => {
        attempts += 1;
        const ignore = opts.ignore as (path: string) => boolean;
        passedAddon = !ignore(addon);
        skippedJson = ignore(json);
        if (attempts < 2) {
          throw Object.assign(
            new Error(
              "Command failed: codesign --sign ABC --timestamp Matter.app\nMatter.app: The timestamp service is not available.",
            ),
            { stderr: "Matter.app: The timestamp service is not available.\n" },
          );
        }
      },
    },
  );
  expect(attempts).toBe(2);
  expect(passedAddon).toBe(true);
  expect(skippedJson).toBe(true);

  let permanentAttempts = 0;
  await expect(
    runMacSign(
      { app: appDir },
      {
        retryDelayMs: 1,
        maxAttempts: 4,
        signAsync: async () => {
          permanentAttempts += 1;
          throw Object.assign(
            new Error(
              "Command failed: codesign --sign ABC --timestamp --entitlements bad.plist Matter.app\nMatter.app: invalid entitlements",
            ),
            { stderr: "Matter.app: invalid entitlements\n" },
          );
        },
      },
    ),
  ).rejects.toThrow("invalid entitlements");
  expect(permanentAttempts).toBe(1);
});

test("runMacSign aborts retry backoff immediately when builder cancellationToken cancels", async () => {
  const dir = await tempFolder("sign-mac-cancel");
  const appDir = join(dir, "Matter.app");
  await mkdir(appDir, { recursive: true });
  const token = new FakeCancellationToken();

  let attempts = 0;
  const start = Date.now();
  const promise = runMacSign(
    { app: appDir },
    {
      cancellationToken: token,
      retryDelayMs: 10_000,
      maxAttempts: 4,
      signAsync: async () => {
        attempts += 1;
        setTimeout(() => token.cancel(), 20);
        throw Object.assign(new Error("Command failed: codesign --timestamp Matter.app"), {
          stderr: "Matter.app: The timestamp service is not available.\n",
        });
      },
    },
  );

  await expect(promise).rejects.toThrow("macOS code signing cancelled");
  expect(attempts).toBe(1);
  expect(Date.now() - start).toBeLessThan(2_000);

  const midWalkToken = new FakeCancellationToken();
  await expect(
    runMacSign(
      { app: appDir },
      {
        cancellationToken: midWalkToken,
        signAsync: async (opts: MacSignOptions) => {
          const ignore = opts.ignore as (path: string) => boolean;
          midWalkToken.cancel();
          ignore(appDir);
        },
      },
    ),
  ).rejects.toThrow("macOS code signing cancelled");

  const postSignToken = new FakeCancellationToken();
  await expect(
    runMacSign(
      { app: appDir },
      {
        cancellationToken: postSignToken,
        signAsync: async () => {
          postSignToken.cancel();
        },
      },
    ),
  ).rejects.toThrow("macOS code signing cancelled");
});

test("verifyDeveloperIdSigned rejects ad-hoc/unsigned apps and accepts Developer ID + stapled apps", async () => {
  await expect(
    verifyDeveloperIdSigned("/tmp/Matter.app", async () => ({
      stdout: "",
      stderr: "Signature=adhoc\n",
    })),
  ).rejects.toThrow("Developer ID Application");

  const calls: string[] = [];
  await verifyDeveloperIdSigned("/tmp/Matter.app", async (file, args) => {
    calls.push(`${file} ${args.join(" ")}`);
    if (file === "/usr/bin/codesign") {
      return {
        stdout: "",
        stderr: "Authority=Developer ID Application: Alexandru I. Florea (Y8V853BAF2)\n",
      };
    }
    return { stdout: "The validate action worked!\n", stderr: "" };
  });
  expect(calls).toEqual([
    "/usr/bin/codesign -dvvv /tmp/Matter.app",
    "/usr/bin/xcrun stapler validate /tmp/Matter.app",
  ]);
});
