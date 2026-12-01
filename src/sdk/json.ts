/** A value that crosses Matter's channels as it is: strict JSON, with no
 * undefined in arrays, dates, maps, cycles or non-finite numbers. */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/** Whether a JSON value is an object: TypeScript doesn't read `Array.isArray`
 * as ruling out a readonly array. */
export const isJsonObject = (
  value: JsonValue | undefined,
): value is { readonly [key: string]: JsonValue } =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Whether `value` is strict JSON as it is, without copying it, an
 * object's undefined fields aside: JSON leaves them out. */
export function isJsonValue(value: unknown): value is JsonValue {
  const ancestors = new Set<object>();
  const walk = (each: unknown): boolean => {
    if (each === null || typeof each === "string" || typeof each === "boolean") return true;
    if (typeof each === "number") return Number.isFinite(each);
    if (typeof each !== "object" || ancestors.has(each)) return false;
    ancestors.add(each);
    try {
      if (Array.isArray(each)) {
        for (let index = 0; index < each.length; index++)
          if (!(index in each) || !walk(each[index])) return false;
        return true;
      }
      const prototype = Object.getPrototypeOf(each);
      if (prototype !== Object.prototype && prototype !== null) return false;
      for (const field of Object.values(each))
        if (field !== undefined && !walk(field)) return false;
      return true;
    } finally {
      ancestors.delete(each);
    }
  };
  return walk(value);
}
