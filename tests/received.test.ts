// A file dropped or pasted on a quark's window away from its computer, as
// that computer keeps the copy it was sent (`matter.files.receive`).
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import { beforeEach, expect, test } from "vitest";
import { receiveFile } from "../src/server/received.ts";
import { tempFolder } from "./temp-folder.ts";

const PDF = new TextEncoder().encode("%PDF-1.7 a report");
const OTHER = new TextEncoder().encode("another report");

let home: string;
beforeEach(async () => {
  home = await tempFolder("received");
});
const receive = (name: string, bytes: Uint8Array) =>
  Effect.runPromise(receiveFile(home, name, bytes));
const modeOf = async (path: string) => (await stat(path)).mode & 0o777;

test("a received file is a new copy at received/<id>/<name>, the person's alone, its folders too", async () => {
  const { path } = await receive("Q3 report.pdf", PDF);
  expect(dirname(dirname(path))).toBe(join(home, "received"));
  expect(basename(path)).toBe("Q3 report.pdf");
  expect(new Uint8Array(await readFile(path))).toEqual(PDF);
  if (process.platform === "win32") return;
  expect(await modeOf(path)).toBe(0o600);
  expect(await modeOf(dirname(path))).toBe(0o700);
  expect(await modeOf(join(home, "received"))).toBe(0o700);
});

test("a second file of the same name is a copy of its own, and the first is left as it was", async () => {
  const first = await receive("notes.txt", PDF);
  const second = await receive("notes.txt", OTHER);
  expect(second.path).not.toBe(first.path);
  expect(new Uint8Array(await readFile(first.path))).toEqual(PDF);
  expect(new Uint8Array(await readFile(second.path))).toEqual(OTHER);
  expect(await readdir(join(home, "received"))).toHaveLength(2);
});

test("a name with path parts lands as one safe name inside its own folder", async () => {
  const name = async (raw: string) => {
    const { path } = await receive(raw, PDF);
    expect(dirname(dirname(path))).toBe(join(home, "received"));
    return path.slice(dirname(path).length + 1);
  };
  expect(await name("../../etc/passwd")).toBe("passwd");
  expect(await name("..\\..\\secrets.txt")).toBe("secrets.txt");
  expect(await name(".env")).toBe("env");
  expect(await name("...")).toBe("attachment");
});
