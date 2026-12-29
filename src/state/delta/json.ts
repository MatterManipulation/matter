// Adapted from Chord (MIT, © Earendil Works): @earendil-works/chord 1.0.4, src/json.ts
import type { JsonValue } from "./index.ts";

const DATA_DESCRIPTOR: PropertyDescriptor = {
  value: undefined,
  writable: true,
  enumerable: true,
  configurable: true,
};

/** Copies a value placed into a draft into an alias-free strict-JSON tree.
 * Matter's rule, as JSON's: an object's undefined properties are left out,
 * while an undefined in an array is refused. */
export function copyJson(value: unknown): JsonValue {
  return copy(value, undefined);
}

function copy(value: unknown, ancestors: Set<object> | undefined): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (Number.isFinite(value)) return value;
    throw new TypeError("Value contains a non-finite number and is not strict JSON");
  }
  if (typeof value !== "object")
    throw new TypeError(`Value contains a non-JSON ${typeof value}; expected strict JSON`);
  const active = ancestors ?? new Set<object>();
  if (active.has(value)) throw new TypeError("Value contains cycles and is not strict JSON");
  active.add(value);
  try {
    if (Array.isArray(value)) {
      // Indices plus `length` only: extra, symbol, and missing keys all change the count.
      if (
        Object.getPrototypeOf(value) !== Array.prototype ||
        Reflect.ownKeys(value).length !== value.length + 1
      ) {
        throw new TypeError("Value must contain strict JSON dense plain arrays");
      }
      const result = new Array<JsonValue>(value.length);
      for (let index = 0; index < value.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, index);
        if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
          throw new TypeError("Value must contain strict JSON enumerable indexed data properties");
        }
        defineData(result, String(index), copy(descriptor.value, active));
      }
      return result;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("Value must contain strict JSON plain objects or arrays");
    }
    const result = Object.create(prototype) as Record<string, JsonValue>;
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key === "symbol")
        throw new TypeError("Value contains a symbol key and is not strict JSON");
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
        throw new TypeError("Value must contain strict JSON enumerable data properties");
      }
      if (descriptor.value === undefined) continue;
      defineData(result, key, copy(descriptor.value, active));
    }
    return result;
  } finally {
    active.delete(value);
  }
}

export function defineData(target: object, key: PropertyKey, value: JsonValue): void {
  DATA_DESCRIPTOR.value = value;
  Object.defineProperty(target, key, DATA_DESCRIPTOR);
  DATA_DESCRIPTOR.value = undefined;
}
