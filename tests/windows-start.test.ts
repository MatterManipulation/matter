import { expect, test } from "vitest";
import { environmentBlock, START_FLAGS, windowsArgument } from "../src/sdk/build/windows-start.ts";

test("a program path is one quoted argument however it is written", () => {
  expect(windowsArgument("C:\\Program Files\\Matter\\Matter.exe")).toBe(
    '"C:\\Program Files\\Matter\\Matter.exe"',
  );
  expect(windowsArgument("C:\\Users\\Me 100%\\node.exe")).toBe('"C:\\Users\\Me 100%\\node.exe"');
  // A quote is escaped, and the backslashes before it doubled.
  expect(windowsArgument('C:\\say "hi"\\x')).toBe('"C:\\say \\"hi\\"\\x"');
  expect(windowsArgument('a\\\\"b')).toBe('"a\\\\\\\\\\"b"');
  // A trailing backslash would escape the closing quote: it is doubled.
  expect(windowsArgument("C:\\Matter dir\\")).toBe('"C:\\Matter dir\\\\"');
  expect(windowsArgument("C:\\Matter dir\\\\")).toBe('"C:\\Matter dir\\\\\\\\"');
  // Backslashes elsewhere stay as they are.
  expect(windowsArgument("\\\\server\\share\\a b")).toBe('"\\\\server\\share\\a b"');
  expect(windowsArgument("")).toBe('""');
});

test("the environment block is each name=value NUL-ended, sorted by name ignoring case, and ended by one more NUL", () => {
  const block = environmentBlock({
    Path: "C:\\Windows;C:\\Tools",
    _under: "1",
    a0: "digit",
    A: "short",
    MATTER_HOME: "C:\\Users\\Me 100%\\.matter",
    beta: "é",
    gone: undefined,
  });
  expect(block).toEqual(
    Buffer.from(
      [
        // By name alone: A before a0, where "A=" would sort after "a0".
        "A=short",
        "a0=digit",
        "beta=é",
        "MATTER_HOME=C:\\Users\\Me 100%\\.matter",
        "Path=C:\\Windows;C:\\Tools",
        // Upper case first: "_" is after the letters, though before "a" as written.
        "_under=1",
        "",
        "",
      ].join("\0"),
      "utf16le",
    ),
  );
  expect(environmentBlock({})).toEqual(Buffer.from("\0\0", "utf16le"));
});

test("the app starts with no console, in a process group of its own, with a Unicode environment, and no breakaway from a job", () => {
  const DETACHED_PROCESS = 0x8;
  const CREATE_NEW_PROCESS_GROUP = 0x200;
  const CREATE_UNICODE_ENVIRONMENT = 0x400;
  expect(START_FLAGS).toBe(
    DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_UNICODE_ENVIRONMENT,
  );
});
