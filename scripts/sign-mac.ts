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
import { machoKind } from "./sign-kit.ts";

const TRANSIENT_SIGN_ERROR =
  /timestamp|timed out|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|network|temporarily unavailable|errSec/i;

type IgnoreEntry = ((filePath: string) => boolean) | RegExp | string;
type IgnoreOption = IgnoreEntry | readonly IgnoreEntry[] | undefined;

export interface MacSignOptions {
  readonly app: string;
  readonly ignore?: IgnoreOption;
  readonly [key: string]: unknown;
}

export interface RunMacSignDeps {
  readonly signAsync?: (opts: MacSignOptions) => Promise<void>;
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

function resolveOsxSign(): { signAsync: (opts: MacSignOptions) => Promise<void> } {
  const req = createRequire(import.meta.url);
  const eb = req.resolve("electron-builder");
  const abl = createRequire(eb).resolve("app-builder-lib/package.json");
  return createRequire(abl)("@electron/osx-sign") as {
    signAsync: (opts: MacSignOptions) => Promise<void>;
  };
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export async function runMacSign(opts: MacSignOptions, deps: RunMacSignDeps = {}): Promise<void> {
  const signAsync = deps.signAsync ?? resolveOsxSign().signAsync;
  const retryDelayMs = deps.retryDelayMs ?? 5_000;
  const maxAttempts = deps.maxAttempts ?? 4;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const signed = new Set<string>();
    const skipped = new Set<string>();
    const ignore = (filePath: string) => {
      if (shouldSkipMacSign(filePath, opts.app, opts.ignore)) {
        skipped.add(filePath);
        return true;
      }
      signed.add(filePath);
      return false;
    };
    try {
      await signAsync({ ...opts, ignore });
      console.log(
        `Signed ${signed.size} macOS Mach-O/bundle targets (skipped ${skipped.size} non-Mach-O files).`,
      );
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (attempt < maxAttempts && TRANSIENT_SIGN_ERROR.test(message)) {
        const delay = retryDelayMs * attempt;
        console.warn(
          `macOS codesign attempt ${attempt}/${maxAttempts} hit transient error, retrying in ${delay}ms: ${message}`,
        );
        await sleep(delay);
        continue;
      }
      throw error;
    }
  }
}
