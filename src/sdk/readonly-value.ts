/** State is changed only through set or a change's mutable draft. It stops
 * at primitives and functions, so a value as wide as an agent's journal
 * stays within the type checker's depth. A primitive is asked first: a
 * branded one (`string & Brand<"NoteId">`) is an object to the type checker
 * too, and would come out as its members. */
type Primitive = string | number | boolean | bigint | symbol | null | undefined;
export type ReadonlyValue<T> = T extends Primitive | ((...args: never[]) => unknown)
  ? T
  : T extends readonly (infer E)[]
    ? E[] extends T
      ? readonly ReadonlyValue<E>[]
      : // A tuple, a rest one too, keeps its positions: mapped as it is.
        { readonly [K in keyof T]: ReadonlyValue<T[K]> }
    : T extends object
      ? { readonly [K in keyof T]: ReadonlyValue<T[K]> }
      : T;
/** The mutable draft available only for the duration of a synchronous change. */
export type Mutable<T> = {
  -readonly [K in keyof T]: T[K] extends Primitive
    ? T[K]
    : T[K] extends object
      ? Mutable<T[K]>
      : T[K];
};
