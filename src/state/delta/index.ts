// Adapted from Chord (MIT, © Earendil Works): @earendil-works/chord 1.0.4, src/delta/index.ts
import { itemAt } from "./item-at.ts";

/** A strict JSON value. */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

const isObj = (value: unknown): value is object => value !== null && typeof value === "object";

// Live state's operations and their immutable application, taken from Chord.
// `record.ts` makes them of a change. They depend on nothing else in Matter.

export type Seg = string | number;
export type Path = readonly Seg[];
export type NonEmptyPath = readonly [Seg, ...Seg[]];

/**
 * Tuples are the form — in memory, on the wire, on disk.
 *
 * `r` is the ONLY op that replaces a whole value. `s`/`d`/`a`/`t` cannot target
 * the root: the type forbids it. `p` and `m` may, because a tracked value can
 * itself be an array. Operation shape is not canonical: an array may be emptied by either
 * a replacement or a root splice.
 */
export type Op =
  | readonly ["r", JsonValue]
  | readonly ["s", NonEmptyPath, JsonValue]
  | readonly ["d", NonEmptyPath]
  | readonly ["a", NonEmptyPath, string]
  | readonly ["t", NonEmptyPath, number]
  | readonly ["p", Path, number, number, JsonValue[]]
  /** Reorder an array in place: `new[i] = old[permutation[i]]`. */
  | readonly ["m", Path, number[]];

// ─── Overlap ─────────────────────────────────────────────────────────────────

/**
 * Longest suffix of `a` that is a prefix of `b`. Probes with indexOf and verifies
 * exact substring equality, so the hot loops are native. A hand-written KMP is
 * asymptotically equivalent and much slower in practice.
 *
 * Always correct: the returned n satisfies a.slice(a.length - n) === b.slice(0, n).
 */
export function overlap(a: string, b: string, scan: number, probe = 64, maxCandidates = 8): number {
  if (a.length === 0 || b.length === 0 || scan === 0) return 0;
  const tail = a.length > scan ? a.slice(a.length - scan) : a;

  // A probe of length h can only find overlaps of at least h — the head must
  // actually occur in `a`. So try a long head first (few candidates, and it
  // catches the large overlaps a rolling window produces), then fall back to one
  // character, which finds any overlap at the cost of more candidates.
  //
  // Candidates are bounded because repetitive output — a build log, or any run of
  // one character — makes a long head match at thousands of positions. Giving up
  // returns 0, which emits a set: larger, never wrong.
  for (const h of [Math.min(probe, b.length), 1]) {
    const head = b.slice(0, h);
    let tried = 0;
    for (let k = tail.indexOf(head); k !== -1; k = tail.indexOf(head, k + 1)) {
      if (++tried > maxCandidates) break;
      const n = tail.length - k;
      if (n <= b.length && tail.slice(k) === b.slice(0, n)) return n;
    }
    if (h === 1) break;
  }
  return 0;
}

// ─── Immutable revision tracking ─────────────────────────────────────────────

// ─── Path safety ─────────────────────────────────────────────────────────────

/**
 * Segments that reach the prototype chain.
 *
 * `JSON.parse` is safe on its own — it makes `__proto__` an own property. What is
 * not safe is `parent[key] = value`, which is exactly what an applier does, and
 * paths are data: `["s", ["__proto__", "isAdmin"], true]` pollutes
 * `Object.prototype` for the whole process.
 *
 * Ops arrive from a facet, a plugin compartment, or a tool whose details may echo
 * model output, so none of it is trusted input.
 */
export const RESERVED_SEGMENTS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

class UnsafePathError extends Error {
  // Not a parameter property: Node's --experimental-strip-types rejects those,
  // and these files are meant to run under it directly.
  readonly segment: Seg;
  constructor(segment: Seg) {
    super(`unsafe path segment: ${String(segment)}`);
    this.segment = segment;
    this.name = "UnsafePathError";
  }
}

/** An op's verb, arity and payload shape, its path a safe one. */
function assertValidOp(op: unknown): asserts op is Op {
  if (!Array.isArray(op) || op.length === 0) throw new TypeError("op is not a tuple");
  switch (op[0]) {
    case "r":
      if (op.length !== 2) throw new TypeError("r arity");
      return;
    case "s":
      if (op.length !== 3) throw new TypeError("s arity");
      assertPathArg(op[1], true);
      return;
    case "d":
      if (op.length !== 2) throw new TypeError("d arity");
      assertPathArg(op[1], true);
      return;
    case "a":
      if (op.length !== 3 || typeof op[2] !== "string") throw new TypeError("a shape");
      assertPathArg(op[1], true);
      return;
    case "t":
      if (op.length !== 3 || !Number.isInteger(op[2]) || op[2] < 0) throw new TypeError("t shape");
      assertPathArg(op[1], true);
      return;
    case "p": {
      if (op.length !== 5) throw new TypeError("p arity");
      assertPathArg(op[1]);
      if (!Number.isInteger(op[2]) || op[2] < 0) throw new TypeError("p index");
      if (!Number.isInteger(op[3]) || op[3] < 0) throw new TypeError("p remove");
      if (!Array.isArray(op[4])) throw new TypeError("p items");
      return;
    }
    case "m":
      if (op.length !== 3) throw new TypeError("m arity");
      assertPathArg(op[1]);
      assertPermutation(op[2]);
      return;
    // Silently skipping an unknown verb is how a newer producer's op vanishes.
    default:
      throw new TypeError(`unknown op verb: ${String(op[0])}`);
  }
}

function assertPathArg(p: unknown, nonEmpty = false): void {
  if (!Array.isArray(p)) throw new TypeError("path is not an array");
  if (nonEmpty && p.length === 0) throw new TypeError("path is empty");
  assertSafePath(p as Path);
}

function assertPermutation(value: unknown): asserts value is number[] {
  if (!Array.isArray(value)) throw new TypeError("m permutation is not an array");
  const seen = new Uint8Array(value.length);
  for (const index of value) {
    if (!Number.isInteger(index) || index < 0 || index >= value.length || seen[index] !== 0) {
      throw new TypeError("m permutation is not a bijection");
    }
    seen[index] = 1;
  }
}

function assertSafePath(path: Path): void {
  for (const seg of path) {
    if (typeof seg === "string") {
      if (RESERVED_SEGMENTS.has(seg)) throw new UnsafePathError(seg);
    } else if (!Number.isInteger(seg) || seg < 0) {
      throw new UnsafePathError(seg);
    }
  }
}

/**
 * An index may address an existing element or append exactly one past the end.
 *
 * This is not an arbitrary cap — it is what keeps the value a `JsonValue`. A
 * sparse array does not survive a JSON round trip: holes serialise to `null` and
 * return as real properties, so `arr[7] = x` on a length-3 array already produces
 * state a replica cannot match. Rejecting the write is more honest than silently
 * diverging.
 *
 * It also removes the denial of service it would otherwise permit:
 * `["s", ["xs", 4294967290], 1]` allocates a 4.29-billion-entry array from one op.
 * Growth stays possible and stays proportional — a change already emits
 * `arr.length = n` as a splice of explicit nulls, whose op size grows with the
 * gap, so a large growth costs a large op rather than a small one.
 */
function assertIndexInRange(parent: readonly unknown[], index: number): void {
  if (index > parent.length) throw new UnsafePathError(index);
}

// ─── Applier ─────────────────────────────────────────────────────────────────

class PathError extends Error {
  readonly path: Path;
  constructor(path: Path) {
    super(`unresolvable path: ${JSON.stringify(path)}`);
    this.path = path;
    this.name = "PathError";
  }
}

function applyOps<T>(target: T | undefined, ops: readonly Op[]): T {
  let root = target as unknown as JsonValue;

  for (const op of ops) {
    assertValidOp(op);
    if (op[0] === "r") {
      // Adopted, not copied. The consumer owns the batch it was handed.
      //
      // Fanning one batch out to several consumers in-process therefore makes
      // their replicas alias each other. That is an ownership rule, not a
      // defect: copy the batch at the fan-out point, or let each consumer
      // decode its own. A batch that crosses a real boundary is already
      // distinct, because serialisation produces fresh objects.
      root = op[1];
      continue;
    }

    const path = op[1];
    assertSafePath(path);

    if (op[0] === "p") {
      const target_ = path.length === 0 ? root : resolve(root, path);
      if (!Array.isArray(target_)) throw new PathError(path);
      target_.splice(op[2], op[3]);
      const chunkSize = 10_000;
      for (let offset = 0; offset < op[4].length; offset += chunkSize) {
        target_.splice(op[2] + offset, 0, ...op[4].slice(offset, offset + chunkSize));
      }
      continue;
    }
    if (op[0] === "m") {
      const target_ = path.length === 0 ? root : resolve(root, path);
      if (!Array.isArray(target_) || target_.length !== op[2].length) throw new PathError(path);
      const previous = target_.slice();
      // A validated permutation: every index is in range, each once.
      for (let index = 0; index < op[2].length; index++)
        target_[index] = itemAt(previous, itemAt(op[2], index));
      continue;
    }

    // s/d/a/t can never target the root — the type forbids it.
    const parent = resolve(root, path.slice(0, -1)) as Record<Seg, JsonValue>;
    const key = path[path.length - 1];
    if (key === undefined) throw new PathError(path);
    if (Array.isArray(parent)) {
      if (typeof key !== "number") throw new UnsafePathError(key);
      assertIndexInRange(parent, key);
    }
    // defineProperty rather than assignment: a setter inherited from the prototype
    // chain would otherwise run on write.
    const write = (value: JsonValue) => {
      Object.defineProperty(parent, key, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    };
    const read = (): unknown => (Object.hasOwn(parent, key) ? parent[key] : undefined);
    switch (op[0]) {
      case "s":
        write(op[2]);
        break;
      case "d":
        if (Array.isArray(parent)) {
          if (typeof key !== "number" || key >= parent.length) throw new PathError(path);
          (parent as unknown as JsonValue[]).splice(key, 1);
        } else delete parent[key];
        break;
      case "a": {
        const current = read();
        if (typeof current !== "string") throw new PathError(path);
        write(`${current}${op[2]}`);
        break;
      }
      case "t": {
        const current = read();
        if (typeof current !== "string") throw new PathError(path);
        write(current.slice(op[2]));
        break;
      }
    }
  }
  return root as unknown as T;
}

/** Apply one operation batch without mutating the previous immutable value. */
export function applyImmutable<T>(target: T | undefined, ops: readonly Op[]): T {
  return applyImmutableBatches(target, [ops]);
}

/**
 * Apply operation batches as one final-result-only replay.
 *
 * Containers copied for an earlier batch may be mutated while applying a later
 * batch, so this deliberately exposes no intermediate revisions.
 */
function applyImmutableBatches<T>(target: T | undefined, batches: Iterable<readonly Op[]>): T {
  let root = target as unknown as JsonValue;
  const owned = new WeakSet<object>();
  for (const ops of batches) {
    for (const op of ops) {
      assertValidOp(op);
      if (op[0] === "r") {
        root = op[1];
        continue;
      }
      root = copyContainers(
        root,
        op[0] === "p" || op[0] === "m" ? op[1] : op[1].slice(0, -1),
        owned,
      );
      root = applyOps(root, [op]);
    }
  }
  return root as unknown as T;
}

function copyContainers(root: JsonValue, path: Path, owned: WeakSet<object>): JsonValue {
  const copy = (value: JsonValue): JsonValue[] | Record<string, JsonValue> => {
    if (Array.isArray(value)) return value.slice();
    if (!isObj(value)) throw new PathError(path);
    const result = Object.create(
      Object.getPrototypeOf(value) === null ? null : Object.prototype,
    ) as Record<string, JsonValue>;
    for (const key of Object.keys(value)) {
      Object.defineProperty(result, key, {
        value: (value as Record<string, JsonValue>)[key],
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return result;
  };
  if (!isObj(root)) throw new PathError(path);
  let copiedRoot: JsonValue[] | Record<string, JsonValue>;
  if (owned.has(root)) copiedRoot = root as JsonValue[] | Record<string, JsonValue>;
  else {
    copiedRoot = copy(root);
    owned.add(copiedRoot);
  }
  let destination = copiedRoot;
  for (const segment of path) {
    if (!Object.hasOwn(destination, segment)) throw new PathError(path);
    if (Array.isArray(destination) && typeof segment !== "number")
      throw new UnsafePathError(segment);
    const child = (destination as Record<Seg, JsonValue | undefined>)[segment];
    if (!isObj(child)) throw new PathError(path);
    if (owned.has(child)) {
      destination = child as JsonValue[] | Record<string, JsonValue>;
      continue;
    }
    const copiedChild = copy(child);
    Object.defineProperty(destination, segment, {
      value: copiedChild,
      writable: true,
      enumerable: true,
      configurable: true,
    });
    owned.add(copiedChild);
    destination = copiedChild;
  }
  return copiedRoot;
}

function resolveValue(root: JsonValue, path: Path): JsonValue | undefined {
  let node: JsonValue | undefined = root;
  for (const seg of path) {
    if (!isObj(node)) throw new PathError(path);
    if (Array.isArray(node) && typeof seg !== "number") throw new UnsafePathError(seg);
    // Own properties only: an inherited getter must not run, and a walk must not
    // escape the value into the prototype chain.
    if (!Object.hasOwn(node, seg as PropertyKey)) throw new PathError(path);
    node = (node as Record<Seg, JsonValue | undefined>)[seg];
  }
  return node;
}

function resolve(root: JsonValue, path: Path): JsonValue {
  const node = resolveValue(root, path);
  if (!isObj(node)) throw new PathError(path);
  return node;
}
