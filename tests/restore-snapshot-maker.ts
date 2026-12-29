// Test-only snapshot maker written from the frozen `restore.json` v1 spec:
// snapshots declared home-relative roots into `<home>/backups/<name>/` and
// runs the restorer's own validator (`validateSnapshot`) on its output.
// Production code carries no writer side; this lives under `tests/` alone.
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { readHeader } from "../src/home/home-format.ts";
import { backupsFolder } from "../src/home/migrating.ts";
import {
  BLOBS_FOLDER,
  isReservedRoot,
  RESTORE_FILE,
  RESTORE_VERSION,
  type RestoreDirectoryEntry,
  type RestoreFileEntry,
  type RestoreInventoryV1,
  type RestoreRoot,
  validateRelativePath,
  validateSnapshot,
} from "../src/home/restore.ts";
import { missingFile } from "../src/sdk/files.ts";

const sortedNames = (names: readonly string[]) =>
  [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

async function readRegularBytes(path: string): Promise<{ bytes: Buffer; mode: number }> {
  return { bytes: await readFile(path), mode: (await lstat(path)).mode & 0o777 };
}

async function storeBlob(blobsDir: string, written: Set<string>, bytes: Buffer): Promise<string> {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (!written.has(sha256)) {
    await mkdir(blobsDir, { recursive: true, mode: 0o700 });
    await writeFile(join(blobsDir, sha256), bytes, { mode: 0o600 });
    written.add(sha256);
  }
  return sha256;
}

/** Creates a frozen v1 snapshot of `rootPaths` inside `<home>/backups/<snapshotName>/`
 * and validates its output through `validateSnapshot`. */
export async function makeRestoreSnapshot(
  home: string,
  snapshotName: string,
  rootPaths: readonly string[],
  options: { readonly extraTopLevel?: Record<string, unknown> } = {},
): Promise<{ readonly snapshotPath: string; readonly inventory: RestoreInventoryV1 }> {
  const header = readHeader(home);
  if (header.kind !== "format")
    throw new Error(`Cannot snapshot home without a public home.json: ${home}`);
  const homeJson = await readRegularBytes(join(home, "home.json"));
  const snapshotPath = join(backupsFolder(home), snapshotName);
  const blobsDir = join(snapshotPath, BLOBS_FOLDER);
  await mkdir(snapshotPath, { recursive: true, mode: 0o700 });

  const writtenBlobs = new Set<string>();
  const roots: RestoreRoot[] = [];

  for (const rootPath of rootPaths) {
    const segments = validateRelativePath(rootPath);
    if (typeof segments === "string" || isReservedRoot(segments[0] ?? ""))
      throw new Error(`"${rootPath}" can't be a snapshot's root`);
    const full = join(home, rootPath);
    let st: Awaited<ReturnType<typeof lstat>> | undefined;
    try {
      st = await lstat(full);
    } catch (error) {
      if (missingFile(error)) st = undefined;
      else throw error;
    }

    if (!st) {
      roots.push({ path: rootPath, kind: "absent" });
      continue;
    }
    if (st.isFile()) {
      const { bytes, mode } = await readRegularBytes(full);
      const sha256 = await storeBlob(blobsDir, writtenBlobs, bytes);
      roots.push({ path: rootPath, kind: "file", sha256, size: bytes.length, mode });
      continue;
    }

    const directories: RestoreDirectoryEntry[] = [];
    const files: RestoreFileEntry[] = [];
    const walk = async (dir: string, relPrefix: string) => {
      for (const name of sortedNames(await readdir(dir))) {
        const entryPath = join(dir, name);
        const rel = relPrefix ? `${relPrefix}/${name}` : name;
        const entryStat = await lstat(entryPath);
        if (entryStat.isDirectory()) {
          directories.push({ path: rel, mode: entryStat.mode & 0o777 });
          await walk(entryPath, rel);
        } else {
          const { bytes, mode } = await readRegularBytes(entryPath);
          const sha256 = await storeBlob(blobsDir, writtenBlobs, bytes);
          files.push({ path: rel, sha256, size: bytes.length, mode });
        }
      }
    };
    await walk(full, "");
    roots.push({
      path: rootPath,
      kind: "directory",
      mode: st.mode & 0o777,
      directories,
      files,
    });
  }

  const inventory: RestoreInventoryV1 = {
    version: RESTORE_VERSION,
    homeJson: {
      base64: homeJson.bytes.toString("base64"),
      mode: homeJson.mode,
    },
    roots,
  };
  const payload = {
    version: inventory.version,
    ...(options.extraTopLevel ?? {}),
    homeJson: inventory.homeJson,
    roots: inventory.roots,
  };
  await writeFile(join(snapshotPath, RESTORE_FILE), `${JSON.stringify(payload, null, 2)}\n`, {
    mode: 0o600,
  });

  // Always pass the maker's output through the restorer's own validator.
  await Effect.runPromise(validateSnapshot(home, snapshotName, header.format));
  return { snapshotPath, inventory };
}
