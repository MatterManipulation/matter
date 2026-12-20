import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import {
  codesignArgs,
  decodeCertificateLink,
  findMachoBinaries,
  machoKind,
  parseDeveloperIdIdentity,
  parseKeychainList,
  runCancellable,
  signKitArchive,
  withCertificateFile,
} from "../scripts/sign-kit.ts";
import { kitDigest, packKitArchive } from "../src/installer/kit.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { systemTar } from "../src/sdk/commands.ts";
import { tempFolder } from "./temp-folder.ts";

const execFileAsync = promisify(execFile);

/** Builds a minimal 32-byte synthetic Mach-O 64-bit little-endian header. */
function macho64LE(filetype: number): Buffer {
  const buf = Buffer.alloc(32);
  buf.writeUInt32BE(0xcffaedfe, 0);
  buf.writeUInt32LE(filetype, 12);
  return buf;
}

/** Builds a minimal 32-byte synthetic Universal/Fat Mach-O header. */
function machoFatBE(nfat: number): Buffer {
  const buf = Buffer.alloc(32);
  buf.writeUInt32BE(0xcafebabe, 0);
  buf.writeUInt32BE(nfat, 4);
  return buf;
}

test("machoKind classifies Mach-O executables and libraries while ignoring Java class and ELF files", () => {
  expect(machoKind(macho64LE(2), "bin/esbuild", 0o755)).toBe("executable");
  expect(machoKind(macho64LE(6), "addon.node", 0o644)).toBe("library");
  expect(machoKind(macho64LE(8), "addon.node", 0o755)).toBe("library");
  expect(machoKind(machoFatBE(2), "bin/tool", 0o755)).toBe("executable");
  expect(machoKind(machoFatBE(2), "lib/addon.node", 0o755)).toBe("library");
  // Java .class file (0xcafebabe + minor=0, major=52 -> uint32BE = 52 > 20).
  expect(machoKind(machoFatBE(52), "Main.class", 0o644)).toBeUndefined();
  // ELF and plain text.
  const elf = Buffer.alloc(32);
  elf.write("\x7fELF", 0, "latin1");
  expect(machoKind(elf, "bin/linux-tool", 0o755)).toBeUndefined();
  expect(machoKind(Buffer.from("#!/usr/bin/env node\n"), "cli.js", 0o755)).toBeUndefined();
});

test("decodeCertificateLink accepts https://, ~/, base64, data URL, file path, and file:// URL without leaking secrets", async () => {
  const dir = await tempFolder("sign-kit-cert");
  const certFile = join(dir, "cert.p12");
  await writeFile(certFile, Buffer.from("fake-p12-bytes"));

  expect(decodeCertificateLink("https://example.com/cert.p12", dir)).toEqual({
    kind: "url",
    url: "https://example.com/cert.p12",
  });
  expect(decodeCertificateLink("~/cert.p12", "/tmp", dir)).toEqual({
    kind: "path",
    path: certFile,
  });
  expect(decodeCertificateLink(certFile, dir)).toEqual({ kind: "path", path: certFile });
  expect(decodeCertificateLink(pathToFileURL(certFile).href, dir)).toEqual({
    kind: "path",
    path: certFile,
  });
  const b64 = Buffer.from("secret-p12").toString("base64");
  expect(decodeCertificateLink(b64, dir)).toEqual({
    kind: "bytes",
    data: Buffer.from("secret-p12"),
  });
  expect(decodeCertificateLink(`data:application/x-pkcs12;base64,${b64}`, dir)).toEqual({
    kind: "bytes",
    data: Buffer.from("secret-p12"),
  });
  expect(() => decodeCertificateLink("not-base64!!!-secret-token", dir)).toThrow(
    /neither an existing certificate file nor valid base64/,
  );
  try {
    decodeCertificateLink("not-base64!!!-secret-token", dir);
  } catch (error) {
    expect((error as Error).message).not.toContain("secret-token");
  }
});

test("parseDeveloperIdIdentity and parseKeychainList extract valid entries", () => {
  const hash = "E3473396ADD0F9B57A459CDD4B5DB0877BB58817";
  const output = [
    `  1) ${hash} "Developer ID Application: Example Corp (TEAM123456)"`,
    "     1 valid identities found",
  ].join("\n");
  expect(parseDeveloperIdIdentity(output)).toBe(hash);
  expect(() => parseDeveloperIdIdentity("0 valid identities found")).toThrow(
    /No valid Developer ID Application identity/,
  );
  expect(
    parseKeychainList('    "/Users/runner/Library/Keychains/login.keychain-db"\n    "/tmp/a.kc"\n'),
  ).toEqual(["/Users/runner/Library/Keychains/login.keychain-db", "/tmp/a.kc"]);
});

test("codesignArgs enables Hardened Runtime and secure timestamp", () => {
  expect(codesignArgs("ABC", "/tmp/k.keychain-db", "/tmp/esbuild")).toEqual([
    "--force",
    "--sign",
    "ABC",
    "--keychain",
    "/tmp/k.keychain-db",
    "--timestamp",
    "--options",
    "runtime",
    "/tmp/esbuild",
  ]);
});

test.runIf(process.platform !== "win32")(
  "signKitArchive signs every Mach-O binary inside kit.tgz, preserves read-only modes, refreshes kit.json, and cleans up keychain",
  async () => {
    const dir = await tempFolder("sign-kit-e2e");
    const kitDir = join(dir, "kit");
    const src = join(dir, "src");
    const binDir = join(src, "node_modules/@esbuild/darwin-arm64/bin");
    const addonDir = join(src, "node_modules/fsevents");
    await mkdir(binDir, { recursive: true });
    await mkdir(addonDir, { recursive: true });
    const esbuildBin = join(binDir, "esbuild");
    const addonFile = join(addonDir, "fsevents.node");
    const jsFile = join(src, "node_modules/index.js");
    await writeFile(esbuildBin, macho64LE(2));
    await chmod(esbuildBin, 0o555); // Read-only executable: must be made writable to sign and restored.
    await writeFile(addonFile, macho64LE(8));
    await writeFile(jsFile, "export const x = 1;\n");
    await symlink(esbuildBin, join(src, "node_modules/esbuild-link"));

    expect((await findMachoBinaries(src)).map((b) => b.kind)).toEqual(["executable", "library"]);

    await mkdir(kitDir, { recursive: true });
    const archive = join(kitDir, "kit.tgz");
    await Effect.runPromise(
      Effect.scoped(packKitArchive(src, archive)).pipe(
        Effect.provideService(
          ProcessLedger,
          ledgerOf(() => () => {}),
        ),
      ),
    );
    const oldDigest = await Effect.runPromise(kitDigest(join(src, "node_modules")));
    const oldArchiveDigest = createHash("sha256")
      .update(await readFile(archive))
      .digest("hex");
    await writeFile(
      join(kitDir, "kit.json"),
      `${JSON.stringify({
        version: "2026.12.20.14",
        platform: "darwin",
        arch: "arm64",
        sha256: oldDigest,
        archive: oldArchiveDigest,
      })}\n`,
    );

    const hash = "E3473396ADD0F9B57A459CDD4B5DB0877BB58817";
    const calls: Array<{
      file: string;
      args: readonly string[];
      env?: NodeJS.ProcessEnv;
      detached?: boolean;
    }> = [];
    let firstCodesignFailed = false;
    const fakeExec = async (
      file: string,
      args: readonly string[],
      options?: { readonly env?: NodeJS.ProcessEnv; readonly detached?: boolean },
    ) => {
      calls.push({ file, args, env: options?.env, detached: options?.detached });
      if (file === systemTar()) {
        return execFileAsync(file, [...args], { encoding: "utf8" });
      }
      if (file === "/usr/bin/security") {
        if (args[0] === "list-keychains" && args.length === 3) {
          return {
            stdout: '    "/Users/runner/Library/Keychains/login.keychain-db"\n',
            stderr: "",
          };
        }
        if (args[0] === "find-identity") {
          return {
            stdout: `  1) ${hash} "Developer ID Application: Test (TEAM123)"\n`,
            stderr: "",
          };
        }
        return { stdout: "", stderr: "" };
      }
      if (file === "/usr/bin/codesign") {
        if (args[0] === "--force") {
          // Simulate a transient Apple timestamp error on the very first call.
          if (!firstCodesignFailed) {
            firstCodesignFailed = true;
            throw new Error("The timestamp service is not available");
          }
          const target = args.at(-1);
          if (target) {
            // Mutate the file as real codesign does (append a signature trailer).
            const existing = await readFile(target);
            await writeFile(target, Buffer.concat([existing, Buffer.from("SIGNED")]));
          }
        }
        return { stdout: "", stderr: "" };
      }
      throw new Error(`Unexpected command: ${file}`);
    };

    const result = await signKitArchive(
      kitDir,
      {
        CSC_LINK: Buffer.from("fake-p12").toString("base64"),
        CSC_KEY_PASSWORD: "super-secret-password",
        APPLE_API_KEY: "/tmp/AuthKey.p8",
        APPLE_API_KEY_ID: "KEY1",
        APPLE_API_ISSUER: "ISSUER1",
        PATH: "/usr/bin",
      },
      { exec: fakeExec, retryDelayMs: 0, cwd: dir },
    );
    expect(result).toEqual({ signed: 2, identity: hash });
    // Subprocesses never inherit signing or notary env variables.
    for (const call of calls) {
      expect(call.env?.CSC_LINK).toBeUndefined();
      expect(call.env?.CSC_KEY_PASSWORD).toBeUndefined();
      expect(call.env?.APPLE_API_KEY).toBeUndefined();
      expect(call.env?.PATH).toBe("/usr/bin");
    }

    // Both Mach-O files signed and verified; JS file and symlink untouched.
    const signedTargets = calls
      .filter((c) => c.file === "/usr/bin/codesign" && c.args[0] === "--verify")
      .map((c) => c.args.at(-1));
    expect(signedTargets).toHaveLength(2);
    expect(signedTargets.some((p) => p?.endsWith("esbuild"))).toBe(true);
    expect(signedTargets.some((p) => p?.endsWith("fsevents.node"))).toBe(true);

    // Keychain was restored and deleted in cleanup (detached from terminal pgrp).
    expect(
      calls.some(
        (c) =>
          c.file === "/usr/bin/security" &&
          c.args[0] === "list-keychains" &&
          c.args.includes("-s") &&
          c.args.at(-1) === "/Users/runner/Library/Keychains/login.keychain-db" &&
          c.args.length === 5 &&
          c.detached === true,
      ),
    ).toBe(true);
    expect(
      calls.some(
        (c) =>
          c.file === "/usr/bin/security" && c.args[0] === "delete-keychain" && c.detached === true,
      ),
    ).toBe(true);

    // Unpack repacked kit.tgz and verify kit.json digests match and 0o555 mode was preserved.
    const unpacked = join(dir, "unpacked");
    await mkdir(unpacked, { recursive: true });
    await execFileAsync(systemTar(), ["-xzf", archive, "-C", unpacked]);
    const unpackedEsbuild = join(unpacked, "node_modules/@esbuild/darwin-arm64/bin/esbuild");
    expect((await readFile(unpackedEsbuild)).subarray(-6).toString()).toBe("SIGNED");
    expect((await lstat(unpackedEsbuild)).mode & 0o777).toBe(0o555);

    const updatedManifest = JSON.parse(await readFile(join(kitDir, "kit.json"), "utf8")) as {
      sha256: string;
      archive: string;
    };
    expect(updatedManifest.sha256).not.toBe(oldDigest);
    expect(updatedManifest.sha256).toBe(
      await Effect.runPromise(kitDigest(join(unpacked, "node_modules"))),
    );
    expect(updatedManifest.archive).toBe(
      createHash("sha256")
        .update(await readFile(archive))
        .digest("hex"),
    );
  },
);

test("security failures never leak CSC_KEY_PASSWORD in error messages", async () => {
  const dir = await tempFolder("sign-kit-redact");
  const secret = "ultra-secret-p12-pass-999";
  let caught = "";
  try {
    await signKitArchive(
      dir,
      { CSC_LINK: Buffer.from("p12").toString("base64"), CSC_KEY_PASSWORD: secret },
      {
        retryDelayMs: 0,
        exec: async (file, args) => {
          if (file === "/usr/bin/security" && args[0] === "list-keychains")
            return { stdout: "", stderr: "" };
          if (file === "/usr/bin/security" && args[0] === "import") {
            const err = new Error(`Command failed: security import -P ${secret}`) as Error & {
              stderr: string;
            };
            err.stderr = "MAC verification failed during PKCS12 import";
            throw err;
          }
          return { stdout: "", stderr: "" };
        },
      },
    );
  } catch (error) {
    caught = (error as Error).message;
  }
  expect(caught).toContain("security import failed");
  expect(caught).toContain("MAC verification failed");
  expect(caught).not.toContain(secret);
});

test("HTTPS CSC_LINK fetch redacts URL credentials and query tokens on error", async () => {
  const dir = await tempFolder("sign-kit-https");
  const secretToken = "top-secret-query-token-777";
  const secretPass = "basic-pass-888";
  let caught = "";
  try {
    await signKitArchive(
      dir,
      {
        CSC_LINK: `https://user:${secretPass}@example.com/cert.p12?token=${secretToken}`,
        CSC_KEY_PASSWORD: "p12-password",
      },
      {
        retryDelayMs: 0,
        fetch: async () => {
          throw new Error(`network failure for https://example.com/cert.p12?token=${secretToken}`);
        },
      },
    );
  } catch (error) {
    caught = (error as Error).message;
  }
  expect(caught).toBe("Failed to fetch CSC_LINK certificate");
  expect(caught).not.toContain(secretToken);
  expect(caught).not.toContain(secretPass);
});

test.skipIf(process.platform === "win32")(
  "runCancellable waits for the full process group to exit before releasing the certificate",
  async () => {
    const dir = await tempFolder("sign-kit-cancel");
    const readyFile = join(dir, "ready");
    const resultFile = join(dir, "result");
    const controller = new AbortController();
    let capturedCertPath = "";

    const grandchildCode = [
      'const fs = require("node:fs");',
      'process.on("SIGINT", () => {',
      "  setTimeout(() => {",
      "    fs.writeFileSync(process.env.RESULT_FILE, String(fs.existsSync(process.env.CERT_PATH)));",
      "    process.exit(0);",
      "  }, 150);",
      "});",
      'fs.writeFileSync(process.env.READY_FILE, "1");',
      "setInterval(() => {}, 1000);",
    ].join("\n");

    const parentCode = [
      'const { spawn } = require("node:child_process");',
      'const child = spawn(process.execPath, ["-e", process.env.GRANDCHILD_CODE], { stdio: "ignore", env: process.env });',
      'process.on("SIGINT", () => process.exit(130));',
      'child.on("close", (code) => process.exit(code ?? 0));',
    ].join("\n");

    const runPromise = withCertificateFile(
      Buffer.from("fake-p12-bytes").toString("base64"),
      async (certPath, signal) => {
        capturedCertPath = certPath;
        await runCancellable(process.execPath, ["-e", parentCode], {
          cwd: dir,
          env: {
            ...process.env,
            CERT_PATH: certPath,
            READY_FILE: readyFile,
            RESULT_FILE: resultFile,
            GRANDCHILD_CODE: grandchildCode,
          },
          signal,
          graceMs: 1_000,
          firstSignal: "SIGINT",
          stdio: "pipe",
        });
      },
      { cwd: dir, signal: controller.signal },
    );

    const deadline = Date.now() + 5_000;
    while (!existsSync(readyFile) && Date.now() < deadline) {
      await new Promise((done) => setTimeout(done, 20));
    }
    expect(existsSync(readyFile)).toBe(true);

    controller.abort(new Error("cancelled"));
    await expect(runPromise).rejects.toThrow("cancelled");
    expect(existsSync(resultFile)).toBe(true);
    expect(await readFile(resultFile, "utf8")).toBe("true");
    expect(existsSync(capturedCertPath)).toBe(false);
  },
);

test.skipIf(process.platform === "win32")(
  "runCancellable escalates to group.kill() when a child ignores SIGINT and cleans up the certificate",
  async () => {
    const dir = await tempFolder("sign-kit-escalate");
    const readyFile = join(dir, "ready");
    const controller = new AbortController();
    let capturedCertPath = "";

    const stubbornCode = [
      'const fs = require("node:fs");',
      'process.on("SIGINT", () => {});',
      'fs.writeFileSync(process.env.READY_FILE, "1");',
      "setInterval(() => {}, 1000);",
    ].join("\n");

    const runPromise = withCertificateFile(
      Buffer.from("fake-p12-bytes").toString("base64"),
      async (certPath, signal) => {
        capturedCertPath = certPath;
        await runCancellable(process.execPath, ["-e", stubbornCode], {
          cwd: dir,
          env: { ...process.env, READY_FILE: readyFile },
          signal,
          graceMs: 120,
          firstSignal: "SIGINT",
          stdio: "pipe",
        });
      },
      { cwd: dir, signal: controller.signal },
    );

    const deadline = Date.now() + 5_000;
    while (!existsSync(readyFile) && Date.now() < deadline) {
      await new Promise((done) => setTimeout(done, 20));
    }
    expect(existsSync(readyFile)).toBe(true);

    controller.abort(new Error("cancelled"));
    await expect(runPromise).rejects.toThrow("cancelled");
    expect(existsSync(capturedCertPath)).toBe(false);
  },
);
