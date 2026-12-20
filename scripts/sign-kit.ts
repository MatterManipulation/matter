// Signs every Mach-O binary inside `artifacts/kit/kit.tgz` with the Developer ID
// certificate, Hardened Runtime and a secure timestamp before electron-builder
// packages and notarises Matter.app. Apple's notary service unpacks `.tgz`
// archives inside the app bundle, while electron-builder signs only unpacked files.

import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import { kitArchiveArgs, kitDigest } from "../src/installer/kit.ts";
import { groupLeader, groupOf, idTaken } from "../src/process-group.ts";
import { systemTar } from "../src/sdk/commands.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { withoutSigning } from "./mac-signing.ts";

const DEFAULT_STOP_GRACE_MS = 5_000;
const unverifiedShutdowns = new WeakSet<object>();

const markUnverifiedShutdown = (error: unknown): unknown => {
  if (typeof error === "object" && error !== null) unverifiedShutdowns.add(error);
  return error;
};

const isUnverifiedShutdown = (error: unknown): boolean =>
  typeof error === "object" && error !== null && unverifiedShutdowns.has(error);

const removeTempTree = async (
  path: string,
  label: string,
  primaryError: unknown,
): Promise<void> => {
  try {
    await Effect.runPromise(
      removeTree(path).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
  } catch (cleanupError) {
    if (primaryError !== undefined) {
      console.warn(
        `Warning: failed to remove ${label} ${path}: ${(cleanupError as Error).message}`,
      );
      return;
    }
    throw cleanupError;
  }
};

const MACHO_32_BE = 0xfeedface;
const MACHO_32_LE = 0xcefaedfe;
const MACHO_64_BE = 0xfeedfacf;
const MACHO_64_LE = 0xcffaedfe;
const FAT_32_BE = 0xcafebabe;
const FAT_32_LE = 0xbebafeca;
const FAT_64_BE = 0xcafebabf;
const FAT_64_LE = 0xbfbafeca;
const MH_EXECUTE = 2;

export type MachoKind = "executable" | "library";

export interface MachoBinary {
  readonly path: string;
  readonly kind: MachoKind;
}

/** Identifies whether the leading 16 bytes of a file belong to a Mach-O binary.
 * Universal (fat) headers distinguish themselves from Java `.class` files (which
 * share `0xcafebabe`) by checking that `nfat_arch` is in the plausible range 1..20. */
export function machoKind(header: Buffer, path: string, mode: number): MachoKind | undefined {
  if (header.length < 16) return undefined;
  const magic = header.readUInt32BE(0);
  if (magic === MACHO_32_BE || magic === MACHO_64_BE) {
    return header.readUInt32BE(12) === MH_EXECUTE ? "executable" : "library";
  }
  if (magic === MACHO_32_LE || magic === MACHO_64_LE) {
    return header.readUInt32LE(12) === MH_EXECUTE ? "executable" : "library";
  }
  if (magic === FAT_32_BE || magic === FAT_64_BE) {
    const nfat = header.readUInt32BE(4);
    if (nfat < 1 || nfat > 20) return undefined;
    return isLibraryName(path) || (mode & 0o111) === 0 ? "library" : "executable";
  }
  if (magic === FAT_32_LE || magic === FAT_64_LE) {
    const nfat = header.readUInt32LE(4);
    if (nfat < 1 || nfat > 20) return undefined;
    return isLibraryName(path) || (mode & 0o111) === 0 ? "library" : "executable";
  }
  return undefined;
}

const isLibraryName = (path: string) => /\.(?:node|dylib|so)$/i.test(path);

/** Walks `folder` without following symlinks and returns every Mach-O file sorted by path. */
export async function findMachoBinaries(folder: string): Promise<MachoBinary[]> {
  const found: MachoBinary[] = [];
  const visit = async (dir: string) => {
    const entries = await readdir(dir);
    entries.sort();
    for (const name of entries) {
      const full = join(dir, name);
      const info = await lstat(full);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) {
        await visit(full);
        continue;
      }
      if (!info.isFile() || info.size < 16) continue;
      const handle = await open(full, "r");
      try {
        const header = Buffer.alloc(16);
        const { bytesRead } = await handle.read(header, 0, 16, 0);
        if (bytesRead < 16) continue;
        const kind = machoKind(header, full, info.mode);
        if (kind) found.push({ path: full, kind });
      } finally {
        await handle.close();
      }
    }
  };
  await visit(folder);
  return found;
}

/** Resolves `CSC_LINK` as electron-builder does: `https://` URL, `file://` URL,
 * local file path (including `~/`), or base64-encoded `.p12` bytes. Never
 * includes secret material in errors. */
export function decodeCertificateLink(
  cscLink: string,
  cwd: string,
  home = homedir(),
):
  | { readonly kind: "url"; readonly url: string }
  | { readonly kind: "path"; readonly path: string }
  | { readonly kind: "bytes"; readonly data: Buffer } {
  const raw = cscLink.trim();
  if (!raw) throw new Error("CSC_LINK is empty");
  if (raw.startsWith("https://")) {
    return { kind: "url", url: raw };
  }
  if (raw.startsWith("file://")) {
    const path = fileURLToPath(raw);
    if (!existsSync(path) || !statSync(path).isFile())
      throw new Error(`CSC_LINK file does not exist: ${path}`);
    return { kind: "path", path };
  }
  // A local path won't contain newlines and is short enough for statSync.
  if (!/[\r\n]/.test(raw) && raw.length <= 1024) {
    const expanded = raw === "~" ? home : raw.startsWith("~/") ? join(home, raw.slice(2)) : raw;
    const candidate = resolve(cwd, expanded);
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return { kind: "path", path: candidate };
    }
  }
  const body = raw.replace(/^data:[^;,]+;base64,/i, "").replace(/\s+/g, "");
  if (!body || body.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body)) {
    throw new Error("CSC_LINK is neither an existing certificate file nor valid base64");
  }
  const data = Buffer.from(body, "base64");
  if (data.length === 0) throw new Error("CSC_LINK decoded to empty certificate data");
  return { kind: "bytes", data };
}

/** Extracts the 40-hex SHA-1 hash of the Developer ID Application identity from
 * `security find-identity -v -p codesigning`. */
export function parseDeveloperIdIdentity(output: string): string {
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^\s*\d+\)\s+([0-9A-Fa-f]{40})\s+"Developer ID Application:\s+/);
    if (match?.[1]) return match[1].toUpperCase();
  }
  throw new Error("No valid Developer ID Application identity found in the signing keychain");
}

/** Parses `security list-keychains -d user` output into unquoted paths. */
export function parseKeychainList(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
}

/** Arguments passed to `/usr/bin/codesign` for each Mach-O binary in the kit.
 * Hardened Runtime + secure timestamp satisfies Apple notarisation without
 * granting unnecessary app entitlements (such as microphone) to build tools. */
export function codesignArgs(identity: string, keychain: string, file: string): string[] {
  return [
    "--force",
    "--sign",
    identity,
    "--keychain",
    keychain,
    "--timestamp",
    "--options",
    "runtime",
    file,
  ];
}

export interface SignKitDeps {
  readonly exec?: (
    file: string,
    args: readonly string[],
    options?: {
      readonly env?: NodeJS.ProcessEnv;
      readonly signal?: AbortSignal;
      readonly detached?: boolean;
    },
  ) => Promise<{ stdout: string; stderr: string }>;
  readonly fetch?: typeof globalThis.fetch;
  readonly retryDelayMs?: number;
  readonly cwd?: string;
  readonly signal?: AbortSignal;
}

const MAX_CERT_BYTES = 10 * 1024 * 1024;

const trySignalGroup = (
  child: ReturnType<typeof spawn>,
  detached: boolean,
  sig: NodeJS.Signals,
): void => {
  if (child.pid === undefined) return;
  if (detached && process.platform !== "win32") {
    if ((child.exitCode !== null || child.signalCode !== null) && idTaken(child.pid)) return;
    try {
      process.kill(-child.pid, sig);
      return;
    } catch (error) {
      // macOS can return EPERM for an unreaped exited group; group.kill() verifies exit below.
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") return;
    }
  }
  try {
    child.kill(sig);
  } catch {
    // Termination and exit verification are enforced by group.kill().
  }
};

const groupEmpty = (pid: number): boolean => {
  try {
    process.kill(-pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
};

export interface RunCancellableOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly shell?: boolean;
  readonly signal?: AbortSignal;
  readonly graceMs?: number;
  readonly firstSignal?: NodeJS.Signals;
  readonly stdio?: "inherit" | "pipe";
}

/** Runs a child process in a `ProcessGroup` of its own and, when `signal`
 * aborts, gives the group `graceMs` to shut down on `firstSignal` before
 * escalating to `group.kill()` (which verifies every member has exited).
 * That keeps temporary credentials alive until shutdown is verified. */
export function runCancellable(
  file: string,
  args: readonly string[],
  options: RunCancellableOptions = {},
): Promise<{ stdout: string; stderr: string }> {
  const {
    cwd,
    env,
    shell,
    signal,
    graceMs = DEFAULT_STOP_GRACE_MS,
    firstSignal = "SIGINT",
    stdio = "inherit",
  } = options;
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new Error(`${file} aborted`));
  }
  const detached = Boolean(groupLeader.detached);
  return new Promise<{ stdout: string; stderr: string }>((resolvePromise, rejectPromise) => {
    const child = spawn(file, [...args], {
      ...groupLeader,
      ...(cwd ? { cwd } : {}),
      ...(env ? { env } : {}),
      ...(shell !== undefined ? { shell } : {}),
      stdio: stdio === "pipe" ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "inherit"],
    });
    const group = groupOf(child);
    let stdout = "";
    let stderr = "";
    if (stdio === "pipe") {
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr?.on("data", (chunk: string) => {
        stderr += chunk;
      });
    }
    let settled = false;
    let aborted = false;
    let abortAt = 0;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    let killPromise: Promise<void> | undefined;
    const clearTimers = () => {
      if (graceTimer) clearTimeout(graceTimer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (aborted) return;
      aborted = true;
      abortAt = Date.now();
      trySignalGroup(child, detached, firstSignal);
      graceTimer = setTimeout(() => {
        killPromise = group.kill();
        killPromise.catch((error) => {
          markUnverifiedShutdown(error);
          if (settled) return;
          settled = true;
          clearTimers();
          rejectPromise(error);
        });
      }, graceMs);
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimers();
      group.release();
      rejectPromise(err);
    });
    child.on("close", (code, sig) => {
      if (settled) return;
      settled = true;
      clearTimers();
      const finish = async () => {
        try {
          if (aborted) {
            if (killPromise) {
              try {
                await killPromise;
              } catch (error) {
                throw markUnverifiedShutdown(error);
              }
            } else if (detached && child.pid !== undefined) {
              const pid = child.pid;
              const deadline = abortAt + graceMs;
              while (!groupEmpty(pid) && !idTaken(pid) && Date.now() < deadline) {
                await new Promise((done) => setTimeout(done, 50));
              }
              if (!groupEmpty(pid) && !idTaken(pid)) {
                try {
                  await group.kill();
                } catch (error) {
                  throw markUnverifiedShutdown(error);
                }
              } else {
                group.release();
              }
            } else {
              try {
                await group.kill();
              } catch (error) {
                throw markUnverifiedShutdown(error);
              }
            }
            rejectPromise(signal?.reason ?? new Error(`${file} aborted`));
            return;
          }
          group.release();
          if (code === 0) {
            resolvePromise({ stdout, stderr });
            return;
          }
          const err = new Error(
            `${file} exited with ${sig ? `signal ${sig}` : `code ${String(code)}`}`,
          ) as Error & { stderr: string };
          err.stderr = stderr;
          rejectPromise(err);
        } catch (error) {
          rejectPromise(error);
        }
      };
      void finish();
    });
  });
}

const defaultExec = (
  file: string,
  args: readonly string[],
  options?: {
    readonly env?: NodeJS.ProcessEnv;
    readonly signal?: AbortSignal;
    readonly detached?: boolean;
  },
) =>
  runCancellable(file, args, {
    ...(options?.env ? { env: options.env } : {}),
    ...(options?.detached ? {} : options?.signal ? { signal: options.signal } : {}),
    firstSignal: "SIGTERM",
    stdio: "pipe",
  });

const sleep = (ms: number, signal?: AbortSignal) =>
  ms <= 0
    ? Promise.resolve()
    : new Promise<void>((done, fail) => {
        if (signal?.aborted) {
          fail(signal.reason ?? new Error("Aborted"));
          return;
        }
        const onAbort = () => {
          clearTimeout(timer);
          fail(signal?.reason ?? new Error("Aborted"));
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          done();
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
      });

/** Runs `/usr/bin/security` without leaking passwords in error messages. */
async function runSecurity(
  exec: NonNullable<SignKitDeps["exec"]>,
  subcommand: string,
  args: readonly string[],
  options: {
    readonly env: NodeJS.ProcessEnv;
    readonly signal?: AbortSignal;
    readonly detached?: boolean;
  },
) {
  try {
    return await exec("/usr/bin/security", [subcommand, ...args], options);
  } catch (error) {
    if (
      isUnverifiedShutdown(error) ||
      (options.signal?.aborted && error === options.signal.reason)
    ) {
      throw error;
    }
    const stderr =
      typeof error === "object" &&
      error !== null &&
      "stderr" in error &&
      typeof error.stderr === "string"
        ? error.stderr.trim()
        : "";
    throw new Error(`security ${subcommand} failed${stderr ? `: ${stderr}` : ""}`);
  }
}

/** Signs a single Mach-O file with retries for transient Apple timestamp server errors. */
async function signFile(
  exec: NonNullable<SignKitDeps["exec"]>,
  identity: string,
  keychain: string,
  file: string,
  retryDelayMs: number,
  options: { readonly env: NodeJS.ProcessEnv; readonly signal: AbortSignal },
) {
  const info = await lstat(file);
  const madeWritable = (info.mode & 0o200) === 0;
  if (madeWritable) await chmod(file, info.mode | 0o200);
  try {
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (options.signal.aborted) throw options.signal.reason ?? new Error("Aborted");
      try {
        await exec("/usr/bin/codesign", codesignArgs(identity, keychain, file), options);
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        if (options.signal.aborted) throw error;
        if (attempt < 3) await sleep(retryDelayMs * attempt, options.signal);
      }
    }
    if (lastError) throw lastError;
    await exec("/usr/bin/codesign", ["--verify", "--strict", file], options);
  } finally {
    if (madeWritable) await chmod(file, info.mode);
  }
}

/** Locates electron-builder's bundled Apple intermediate certs keychain when available. */
function findBundledRootCerts(): string | undefined {
  try {
    const req = createRequire(import.meta.url);
    const eb = req.resolve("electron-builder");
    const appBuilderPkg = createRequire(eb).resolve("app-builder-lib/package.json");
    const candidate = join(appBuilderPkg, "..", "certs", "root_certs.keychain");
    return existsSync(candidate) ? candidate : undefined;
  } catch {
    return undefined;
  }
}

/** Resolves `CSC_LINK` once into a local `.p12` file path for both kit signing
 * and electron-builder (never handing electron-builder an `https://` URL that
 * it would download again or log with credentials/query tokens). Owns
 * `SIGINT`/`SIGTERM` cleanup unless an outer `signal` is passed, removing any
 * temporary certificate file before re-raising the signal. */
export async function withCertificateFile<T>(
  cscLink: string,
  fn: (certPath: string, signal: AbortSignal) => Promise<T>,
  options: {
    readonly cwd?: string;
    readonly fetch?: typeof globalThis.fetch;
    readonly signal?: AbortSignal;
  } = {},
): Promise<T> {
  const cwd = options.cwd ?? process.cwd();
  const fetcher = options.fetch ?? globalThis.fetch;
  const controller = new AbortController();
  let interrupted: NodeJS.Signals | undefined;
  const onSignal = (sig: NodeJS.Signals) => {
    if (interrupted) return;
    interrupted = sig;
    controller.abort(new Error(`Interrupted by ${sig}`));
  };
  const onOuterAbort = () => controller.abort(options.signal?.reason ?? new Error("Aborted"));
  if (options.signal) {
    if (options.signal.aborted) onOuterAbort();
    else options.signal.addEventListener("abort", onOuterAbort, { once: true });
  } else {
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  }

  let work: string | undefined;
  let bodyError: unknown;
  try {
    const cert = decodeCertificateLink(cscLink, cwd);
    if (cert.kind === "path") return await fn(cert.path, controller.signal);

    work = await mkdtemp(join(tmpdir(), "matter-cert-"));
    await chmod(work, 0o700);
    let data: Buffer;
    if (cert.kind === "url") {
      let parsed: URL;
      try {
        parsed = new URL(cert.url);
      } catch {
        throw new Error("CSC_LINK is not a valid HTTPS URL");
      }
      const headers: Record<string, string> = {};
      if (parsed.username || parsed.password) {
        const pair = `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`;
        headers.authorization = `Basic ${Buffer.from(pair, "utf8").toString("base64")}`;
        parsed.username = "";
        parsed.password = "";
      }
      let response: Response;
      try {
        response = await fetcher(parsed.href, { headers, signal: controller.signal });
      } catch {
        throw new Error("Failed to fetch CSC_LINK certificate");
      }
      if (!response.ok) {
        throw new Error(`Failed to fetch CSC_LINK certificate (HTTP ${response.status})`);
      }
      data = Buffer.from(await response.arrayBuffer());
      if (data.length === 0 || data.length > MAX_CERT_BYTES) {
        throw new Error("Fetched CSC_LINK certificate has an unexpected size");
      }
    } else {
      data = cert.data;
    }
    const certPath = join(work, "cert.p12");
    await writeFile(certPath, data, { mode: 0o600 });
    return await fn(certPath, controller.signal);
  } catch (error) {
    bodyError = error;
    throw error;
  } finally {
    const stopUnverified = isUnverifiedShutdown(bodyError);
    try {
      if (work) {
        if (stopUnverified) {
          console.warn(
            `Warning: leaving temporary certificate directory ${work} in place because signing shutdown could not be verified.`,
          );
        } else {
          await removeTempTree(work, "temporary certificate directory", bodyError);
        }
      }
    } finally {
      if (options.signal) {
        options.signal.removeEventListener("abort", onOuterAbort);
      } else {
        process.off("SIGINT", onSignal);
        process.off("SIGTERM", onSignal);
      }
    }
    if (interrupted && !stopUnverified) {
      process.kill(process.pid, interrupted);
    }
  }
}

/** Unpacks `kit.tgz`, signs every Mach-O binary inside it with the Developer ID
 * certificate from `env`, repacks `kit.tgz`, and refreshes `kit.json`'s digests. */
export async function signKitArchive(
  kitDir: string,
  env: NodeJS.ProcessEnv,
  deps: SignKitDeps = {},
): Promise<{ readonly signed: number; readonly identity: string }> {
  const cscLink = env.CSC_LINK ?? "";
  const cscKeyPassword = env.CSC_KEY_PASSWORD ?? "";
  if (!cscLink || !cscKeyPassword) {
    throw new Error("signKitArchive requires CSC_LINK and CSC_KEY_PASSWORD");
  }
  const exec = deps.exec ?? defaultExec;
  const retryDelayMs = deps.retryDelayMs ?? 5_000;
  const cwd = deps.cwd ?? process.cwd();
  const cleanEnv = withoutSigning(env);
  const archive = join(kitDir, "kit.tgz");
  const manifestPath = join(kitDir, "kit.json");

  return await withCertificateFile(
    cscLink,
    async (certPath, signal) => {
      const work = await mkdtemp(join(tmpdir(), "matter-sign-kit-"));
      await chmod(work, 0o700);
      const staging = join(work, "staging");
      const keychain = join(work, "kit-signing.keychain-db");
      const keychainPassword = randomBytes(32).toString("base64");
      let previousKeychains: string[] | undefined;
      let keychainCreated = false;
      const runOpts = { env: cleanEnv, signal };
      // Run cleanup security commands detached from the terminal's foreground
      // process group so a Ctrl-C SIGINT cannot abort keychain restoration.
      const cleanupOpts = { env: cleanEnv, detached: true };

      let kitError: unknown;
      try {
        const extraKeychains: string[] = [];
        const bundledRoots = findBundledRootCerts();
        if (bundledRoots) {
          const copiedRoots = join(work, "root_certs.keychain");
          await copyFile(bundledRoots, copiedRoots);
          extraKeychains.push(copiedRoots);
        }

        const listed = await runSecurity(exec, "list-keychains", ["-d", "user"], runOpts);
        previousKeychains = parseKeychainList(listed.stdout);

        keychainCreated = true;
        await runSecurity(exec, "create-keychain", ["-p", keychainPassword, keychain], runOpts);
        await runSecurity(exec, "set-keychain-settings", ["-lut", "21600", keychain], runOpts);
        await runSecurity(exec, "unlock-keychain", ["-p", keychainPassword, keychain], runOpts);
        await runSecurity(
          exec,
          "list-keychains",
          [
            "-d",
            "user",
            "-s",
            keychain,
            ...extraKeychains,
            ...previousKeychains.filter(
              (item) => item !== keychain && !extraKeychains.includes(item),
            ),
          ],
          runOpts,
        );
        await runSecurity(
          exec,
          "import",
          [
            certPath,
            "-k",
            keychain,
            "-P",
            cscKeyPassword,
            "-T",
            "/usr/bin/codesign",
            "-T",
            "/usr/bin/security",
          ],
          runOpts,
        );
        await runSecurity(
          exec,
          "set-key-partition-list",
          ["-S", "apple-tool:,apple:,codesign:", "-s", "-k", keychainPassword, keychain],
          runOpts,
        );

        const identities = await runSecurity(
          exec,
          "find-identity",
          ["-v", "-p", "codesigning", keychain],
          runOpts,
        );
        const identity = parseDeveloperIdIdentity(identities.stdout);

        await mkdir(staging, { recursive: true });
        await exec(systemTar(), ["-xzf", archive, "-C", staging], runOpts);

        const binaries = await findMachoBinaries(staging);
        if (binaries.length === 0) {
          throw new Error(`No Mach-O binaries found inside ${archive}`);
        }
        for (const binary of binaries) {
          await signFile(exec, identity, keychain, binary.path, retryDelayMs, runOpts);
        }

        if (signal.aborted) throw signal.reason ?? new Error("Aborted");
        const nextArchive = join(kitDir, "kit.tgz.signed");
        await exec(systemTar(), kitArchiveArgs(process.platform, staging, nextArchive), runOpts);
        await rename(nextArchive, archive);

        const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
          version: string;
          platform: string;
          arch: string;
          sha256: string;
          archive: string;
        };
        const identityDigest = await Effect.runPromise(
          kitDigest(join(staging, "node_modules")).pipe(
            Effect.catch(({ cause }) => Effect.die(cause)),
          ),
        );
        const archiveDigest = createHash("sha256")
          .update(await readFile(archive))
          .digest("hex");
        await writeFile(
          manifestPath,
          `${JSON.stringify({ ...manifest, sha256: identityDigest, archive: archiveDigest })}\n`,
        );
        console.log(`Signed ${binaries.length} Mach-O binaries inside kit.tgz.`);
        return { signed: binaries.length, identity };
      } catch (error) {
        kitError = error;
        throw error;
      } finally {
        const stopUnverified = isUnverifiedShutdown(kitError);
        if (previousKeychains !== undefined) {
          await runSecurity(
            exec,
            "list-keychains",
            ["-d", "user", "-s", ...previousKeychains],
            cleanupOpts,
          ).catch((error) => {
            console.warn(
              `Warning: failed to restore macOS keychain search list: ${(error as Error).message}`,
            );
          });
        }
        if (keychainCreated && !stopUnverified) {
          await runSecurity(exec, "delete-keychain", [keychain], cleanupOpts).catch((error) => {
            console.warn(
              `Warning: failed to delete temporary signing keychain: ${(error as Error).message}`,
            );
          });
        }
        if (stopUnverified) {
          console.warn(
            `Warning: leaving temporary signing directory ${work} in place because kit-signing shutdown could not be verified.`,
          );
        } else {
          await removeTempTree(work, "temporary signing directory", kitError);
        }
      }
    },
    {
      cwd,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(deps.signal ? { signal: deps.signal } : {}),
    },
  );
}
