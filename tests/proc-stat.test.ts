import { expect, test } from "vitest";
import { hasExited } from "../src/proc-stat.ts";

// Pure readings of a state as each system writes it: nothing here looks at,
// signals or waits for a process.

test("Linux: a zombie or a dead process has exited, every other state hasn't", () => {
  for (const state of ["Z", "X", undefined]) expect(hasExited(state, "linux")).toBe(true);
  // `D` is uninterruptible I/O, which can still write after SIGKILL; `t` is traced.
  for (const state of ["R", "S", "D", "T", "t", "I"]) expect(hasExited(state, "linux")).toBe(false);
});

test("macOS: a zombie, or one carrying ps's `E` (trying to exit), has exited", () => {
  for (const state of ["?Es", "?E", "Z", "Zs", "Z+", "UE", undefined]) {
    expect(hasExited(state, "darwin")).toBe(true);
  }
});

test("macOS: `X` is a traced process, not a dead one, and `U` is a wait, not an exit", () => {
  for (const state of ["SX", "Us", "U", "S", "R", "Ss+", "I", "T", "SN"]) {
    expect(hasExited(state, "darwin")).toBe(false);
  }
});
