import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import {
  appUserModelId,
  desktopNameFor,
  MATTER_APP_ID,
  MATTER_DEV_APP_ID,
  MATTER_PRODUCT_NAME,
} from "../src/shell/app-id.ts";

// electron-builder's NsisTarget.js namespace UUID for deriving the Windows uninstall GUID from appId.
const ELECTRON_BUILDER_NS_UUID = "50e065bc-3134-11e6-9bab-38c9862bdaf3";

function uuidv5(name: string, namespace: string): string {
  const nsBytes = Buffer.from(namespace.replaceAll("-", ""), "hex");
  const digest = createHash("sha1").update(nsBytes).update(name, "utf8").digest();
  digest[6] = ((digest[6] ?? 0) & 0x0f) | 0x50;
  digest[8] = ((digest[8] ?? 0) & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

test("Matter's app ID is the one its package is built with", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  expect(pkg.build.appId).toBe(MATTER_APP_ID);
  expect(pkg.desktopName).toBe(desktopNameFor(true));
  expect(pkg.build.linux.syncDesktopName).toBe(true);
});

test("Windows NSIS uninstall GUID is pinned to the UUIDv5 derived from the app ID", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  expect(pkg.build.nsis.guid).toBe(uuidv5(pkg.build.appId, ELECTRON_BUILDER_NS_UUID));
});

test("unpackaged development runs use the .dev identity on Windows and Linux", () => {
  expect(appUserModelId(true)).toBe(MATTER_APP_ID);
  expect(appUserModelId(false)).toBe(MATTER_DEV_APP_ID);
  expect(desktopNameFor(true)).toBe(`${MATTER_APP_ID}.desktop`);
  expect(desktopNameFor(false)).toBe(`${MATTER_DEV_APP_ID}.desktop`);
});

test("Matter's display name, executable and Linux package name stay independent of the app ID", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  expect(pkg.build.productName).toBe(MATTER_PRODUCT_NAME);
  expect(pkg.name).toBe("matter");
  expect(pkg.build.linux.executableName).toBe("matter");
});
