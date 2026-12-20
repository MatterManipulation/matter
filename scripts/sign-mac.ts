// Logic behind electron-builder's custom mac.sign hook (scripts/sign-mac.mjs):
// wraps @electron/osx-sign so only real Mach-O binaries and nested bundles
// (.app, .framework, ...) are individually signed. Because Matter sets
// `asar: false`, osx-sign's default isBinaryFile() walk flags hundreds of
// non-code files (fonts, images, JSON tables, kit.tgz, etc.) and calls
// `codesign --timestamp` sequentially on every one, which takes minutes and
// triggers Apple timestamp-service rate limits. Signing the enclosing bundle
// seals all non-Mach-O resources into CodeResources instead.

import { closeSync, openSync, readSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { withoutSigning } from "./mac-signing.ts";
import { machoKind, runCancellable } from "./sign-kit.ts";

const TRANSIENT_DIAGNOSTIC =
  /timestamp service is not available|a timestamp was expected|timestamp[^\n]*(?:not available|failed|error|timed out|unable)|timed out|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|temporarily unavailable/i;

type IgnoreEntry = ((filePath: string) => boolean) | RegExp | string;
type IgnoreOption = IgnoreEntry | readonly IgnoreEntry[] | undefined;

export interface CancellationLike {
  readonly cancelled: boolean;
  once?(event: "cancel", listener: () => void): unknown;
  off?(event: "cancel", listener: () => void): unknown;
  removeListener?(event: "cancel", listener: () => void): unknown;
}

export interface MacSignOptions {
  readonly app: string;
  readonly ignore?: IgnoreOption;
  readonly [key: string]: unknown;
}

export interface RunMacSignDeps {
  readonly signAsync?: (opts: MacSignOptions) => Promise<void>;
  readonly cancellationToken?: CancellationLike;
  readonly retryDelayMs?: number;
  readonly maxAttempts?: number;
}

/** Reads the leading 16 bytes of a regular file and returns whether it is a Mach-O binary. */
function isMachoFileSync(filePath: string, mode: number): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const header = Buffer.alloc(16);
    const bytesRead = readSync(fd, header, 0, 16, 0);
    return machoKind(header.subarray(0, bytesRead), filePath, mode) !== undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function matchesIgnore(ignore: IgnoreOption, filePath: string): boolean {
  if (!ignore) return false;
  const list = Array.isArray(ignore) ? ignore : [ignore];
  return list.some((entry) =>
    typeof entry === "function" ? Boolean(entry(filePath)) : Boolean(filePath.match(entry)),
  );
}

/** Returns true for files that @electron/osx-sign should skip: anything already
 * ignored by electron-builder, plus regular files that are not Mach-O binaries.
 * Never skips the app bundle itself or nested directories (.app, .framework). */
export function shouldSkipMacSign(
  filePath: string,
  appPath: string,
  prevIgnore?: IgnoreOption,
): boolean {
  if (matchesIgnore(prevIgnore, filePath)) return true;
  if (filePath === appPath) return false;
  let info: ReturnType<typeof statSync>;
  try {
    info = statSync(filePath);
  } catch {
    return false;
  }
  if (!info.isFile()) return false;
  return !isMachoFileSync(filePath, info.mode);
}

/** Extracts the subprocess diagnostic text without the leading `Command failed: ...`
 * command line, so flags like `--timestamp` never trigger a false transient match. */
export function isTransientMacSignError(error: unknown): boolean {
  if (typeof error === "object" && error !== null) {
    const stderr = "stderr" in error && typeof error.stderr === "string" ? error.stderr.trim() : "";
    if (stderr) return TRANSIENT_DIAGNOSTIC.test(stderr);
  }
  const message = error instanceof Error ? error.message : String(error);
  const diagnostic = message.startsWith("Command failed:")
    ? message.slice(message.indexOf("\n") + 1)
    : message;
  return diagnostic !== message || !message.startsWith("Command failed:")
    ? TRANSIENT_DIAGNOSTIC.test(diagnostic)
    : false;
}

function resolveOsxSign(): { signAsync: (opts: MacSignOptions) => Promise<void> } {
  const req = createRequire(import.meta.url);
  const eb = req.resolve("electron-builder");
  const abl = createRequire(eb).resolve("app-builder-lib/package.json");
  return createRequire(abl)("@electron/osx-sign") as {
    signAsync: (opts: MacSignOptions) => Promise<void>;
  };
}

function sleepWithCancel(ms: number, token?: CancellationLike): Promise<void> {
  if (token?.cancelled) return Promise.reject(new Error("macOS code signing cancelled"));
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((done, fail) => {
    const detach = () => {
      if (token?.off) token.off("cancel", onCancel);
      else token?.removeListener?.("cancel", onCancel);
    };
    const onCancel = () => {
      clearTimeout(timer);
      detach();
      fail(new Error("macOS code signing cancelled"));
    };
    const timer = setTimeout(() => {
      detach();
      done();
    }, ms);
    token?.once?.("cancel", onCancel);
  });
}

export async function runMacSign(opts: MacSignOptions, deps: RunMacSignDeps = {}): Promise<void> {
  const signAsync = deps.signAsync ?? resolveOsxSign().signAsync;
  const token = deps.cancellationToken;
  const retryDelayMs = deps.retryDelayMs ?? 5_000;
  const maxAttempts = deps.maxAttempts ?? 4;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (token?.cancelled) throw new Error("macOS code signing cancelled");
    const signed = new Set<string>();
    const skipped = new Set<string>();
    const ignore = (filePath: string) => {
      if (token?.cancelled) throw new Error("macOS code signing cancelled");
      if (shouldSkipMacSign(filePath, opts.app, opts.ignore)) {
        skipped.add(filePath);
        return true;
      }
      signed.add(filePath);
      return false;
    };
    try {
      await signAsync({ ...opts, ignore });
      if (token?.cancelled) throw new Error("macOS code signing cancelled");
      console.log(
        `Signed ${signed.size} macOS Mach-O/bundle targets (skipped ${skipped.size} non-Mach-O files).`,
      );
      return;
    } catch (error) {
      if (token?.cancelled) throw error;
      if (attempt < maxAttempts && isTransientMacSignError(error)) {
        const delay = retryDelayMs * attempt;
        const message = error instanceof Error ? error.message : String(error);
        console.warn(
          `macOS codesign attempt ${attempt}/${maxAttempts} hit transient error, retrying in ${delay}ms: ${message}`,
        );
        await sleepWithCancel(delay, token);
        continue;
      }
      throw error;
    }
  }
}

/** Verifies that electron-builder actually Developer ID signed and notarised
 * `appPath`. Needed because setting `mac.sign` suppresses electron-builder's
 * built-in `forceCodeSigning` error when no identity is found in its keychain. */
export async function verifyDeveloperIdSigned(
  appPath: string,
  exec: (file: string, args: readonly string[]) => Promise<{ stdout: string; stderr: string }> = (
    file,
    args,
  ) => runCancellable(file, args, { env: withoutSigning(process.env), stdio: "pipe" }),
): Promise<void> {
  const display = await exec("/usr/bin/codesign", ["-dvvv", appPath]);
  const output = `${display.stdout}\n${display.stderr}`;
  if (!/^Authority=Developer ID Application: /m.test(output)) {
    throw new Error(`${appPath} is not signed with a Developer ID Application certificate`);
  }
  await exec("/usr/bin/xcrun", ["stapler", "validate", appPath]);
}
