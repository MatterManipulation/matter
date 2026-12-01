// `pnpm package`'s Mac signing switch (`scripts/mac-signing.ts`): which
// environment gives electron-builder which arguments, with no certificate.
import { expect, test } from "vitest";
import { ENTITLEMENTS, macSigning, withoutSigning } from "../scripts/mac-signing.ts";

const certificate = { CSC_LINK: "certificate.p12", CSC_KEY_PASSWORD: "its password" };
const notary = {
  APPLE_API_KEY: "/runner/temp/AuthKey.p8",
  APPLE_API_KEY_ID: "KEY0000001",
  APPLE_API_ISSUER: "00000000-0000-0000-0000-000000000000",
};

test("with no certificate the app is ad-hoc signed, as package.json's build says", () => {
  const plan = macSigning({ PATH: "/usr/bin" });
  expect(plan.kind).toBe("ad-hoc");
  expect(plan.args).toEqual([]);
  expect(plan.env).toEqual({ PATH: "/usr/bin" });
});

test("secrets GitHub doesn't hold arrive empty, and are no certificate", () => {
  const empty = { CSC_LINK: "", CSC_KEY_PASSWORD: "", APPLE_API_KEY: "", MAC_NOTARIZE: "" };
  const plan = macSigning(empty);
  expect(plan.kind).toBe("ad-hoc");
  // electron-builder takes an empty CSC_LINK for a certificate to import.
  expect(plan.env).toEqual({ MAC_NOTARIZE: "" });
});

test("the notary key without a certificate builds ad-hoc, and doesn't reach electron-builder", () => {
  const plan = macSigning({ ...notary, PATH: "/usr/bin" });
  expect(plan.kind).toBe("ad-hoc");
  expect(plan.env).toEqual({ PATH: "/usr/bin" });
});

test("a certificate and the notary key sign with Developer ID, hardened, and notarise", () => {
  const env = { ...certificate, ...notary, PATH: "/usr/bin" };
  const plan = macSigning(env);
  expect(plan.kind).toBe("developer-id");
  expect(plan.args).toEqual([
    "--config.mac.identity=",
    "--config.mac.hardenedRuntime=true",
    `--config.mac.entitlements=${ENTITLEMENTS}`,
    `--config.mac.entitlementsInherit=${ENTITLEMENTS}`,
    "--config.forceCodeSigning=true",
    "--config.dmg.sign=true",
  ]);
  // electron-builder reads all five itself.
  expect(plan.env).toEqual(env);
});

test("a certificate without the notary key stops the build, naming what is missing", () => {
  expect(() => macSigning({ ...certificate, APPLE_API_KEY: notary.APPLE_API_KEY })).toThrow(
    /notarised too.*APPLE_API_KEY_ID, APPLE_API_ISSUER not set/,
  );
});

test("half a certificate stops the build", () => {
  expect(() => macSigning({ CSC_LINK: "certificate.p12", ...notary })).toThrow(
    /only CSC_LINK is set/,
  );
  expect(() => macSigning({ CSC_KEY_PASSWORD: "its password" })).toThrow(
    /only CSC_KEY_PASSWORD is set/,
  );
});

test("the key's text in place of its file stops the build without saying it", () => {
  const text = "-----BEGIN PRIVATE KEY-----\nsecret-material\n-----END PRIVATE KEY-----";
  let message = "";
  try {
    macSigning({ ...certificate, ...notary, APPLE_API_KEY: text });
  } catch (error) {
    message = (error as Error).message;
  }
  expect(message).toMatch(/path of the App Store Connect key's \.p8 file/);
  expect(message).not.toContain("secret-material");
});

test("MAC_NOTARIZE=required stops a build with no certificate, and signs one with it", () => {
  expect(() => macSigning({ MAC_NOTARIZE: "required" })).toThrow(/ad-hoc signed/);
  expect(macSigning({ MAC_NOTARIZE: "required", ...certificate, ...notary }).kind).toBe(
    "developer-id",
  );
});

test("MAC_NOTARIZE is required or unset", () => {
  expect(() => macSigning({ MAC_NOTARIZE: "yes" })).toThrow(/"required" or unset, not "yes"/);
});

test("everything but electron-builder runs without the signing values", () => {
  expect(
    withoutSigning({ ...certificate, ...notary, MAC_NOTARIZE: "required", HOME: "/h" }),
  ).toEqual({ MAC_NOTARIZE: "required", HOME: "/h" });
});
