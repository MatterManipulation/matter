import * as Schema from "effect/Schema";
import type { PermissionKey, SecretKey } from "./keys.ts";
import { type Members, matterService } from "./service.ts";

/** What every setting's row says: its title and help, which Matter's one
 * settings search also reads. */
interface Row {
  readonly title: string;
  readonly help: string;
  /** Other words a person may search for it by. */
  readonly synonyms?: readonly string[];
}

/** A number's row: its bounds and step, which its control draws. */
interface NumberRow extends Row {
  readonly min: number;
  readonly max: number;
  readonly step?: number;
}
/** A text's row: at most `maxLength` characters, each code point one. */
interface TextRow extends Row {
  readonly maxLength?: number;
  /** Grows to eight lines, then scrolls; saves when the person leaves it. */
  readonly multiline?: boolean;
}

/** A setting's kind, value schema and row, which keeps what its control draws. */
export interface SettingSpec<A, Kind extends string, R extends Row = Row> {
  readonly kind: Kind;
  readonly row: R;
  readonly schema: Schema.ConstraintCodec<A, unknown, never, never>;
  /** What it is until the person changes it, and after a reset. */
  readonly default: A;
  /** The choices a select offers, in order. */
  readonly options?: readonly { readonly value: A; readonly label: string }[];
}

/** A secret's row: the person enters it, Matter keeps it, and no
 * window ever reads it back. The backend reads it with `Secrets.get(key)`. */
export interface SecretSpec {
  readonly kind: "secret";
  readonly required?: true | readonly [PermissionKey, ...PermissionKey[]];
  readonly row: Row;
  readonly key: SecretKey;
}

const MAX_TEXT = 10_000;

/** The kinds of setting, each a Matter settings row. */
export const Setting = {
  toggle: (row: Row & { readonly default: boolean }): SettingSpec<boolean, "toggle"> => ({
    kind: "toggle",
    row,
    schema: Schema.Boolean,
    default: row.default,
  }),
  select: <const V extends string>(
    row: Row & {
      readonly options: readonly [
        { readonly value: V; readonly label: string },
        ...{ readonly value: V; readonly label: string }[],
      ];
      readonly default: NoInfer<V>;
    },
  ): SettingSpec<V, "select"> => {
    const values = row.options.map((option) => option.value);
    const twice = values.find((value, index) => values.indexOf(value) !== index);
    if (twice !== undefined) throw new TypeError(`${row.title} offers "${twice}" twice`);
    return {
      kind: "select",
      row,
      schema: Schema.Literals(values) as never,
      default: row.default,
      options: row.options,
    };
  },
  number: (
    row: NumberRow & { readonly default: number },
  ): SettingSpec<number, "number", NumberRow> => {
    if (!(row.min <= row.max))
      throw new TypeError(`${row.title}'s min (${row.min}) is above its max (${row.max})`);
    if (row.step !== undefined && !(row.step > 0))
      throw new TypeError(`${row.title}'s step is more than 0`);
    return {
      kind: "number",
      row,
      schema: Schema.Finite.check(Schema.isBetween({ minimum: row.min, maximum: row.max })),
      default: row.default,
    };
  },
  text: (row: TextRow & { readonly default: string }): SettingSpec<string, "text", TextRow> => ({
    kind: "text",
    row,
    // Code points, as Matter counts every text a person writes: 40 emoji are 40.
    schema: Schema.String.check(Schema.isMaxCodePoints(row.maxLength ?? MAX_TEXT)),
    default: row.default,
  }),
  secret: (
    row: Row & {
      readonly key: SecretKey;
      readonly required?: true | readonly [PermissionKey, ...PermissionKey[]];
    },
  ): SecretSpec => ({
    kind: "secret",
    row,
    key: row.key,
    ...(row.required === undefined ? {} : { required: row.required }),
  }),
};

// biome-ignore lint/suspicious/noExplicitAny: a setting of any value, as a list of them holds
type AnySettingSpec = SettingSpec<any, string> | SecretSpec;

/** A setting the quark reads (`Settings.get`) and a window shows
 * (`useSetting`), by its key. */
export interface SettingRef<
  A,
  Key extends string = string,
  // biome-ignore lint/suspicious/noExplicitAny: a row of any kind; each setting's ref names its own
  Spec extends SettingSpec<A, string, any> = SettingSpec<A, string>,
> {
  readonly kind: "setting";
  readonly key: Key;
  /** Its spec as declared, with its row's bounds. */
  readonly spec: Spec;
}

/** A secret's row, by its key. */
export interface SecretRef<Key extends string = string> {
  readonly kind: "secret";
  readonly key: Key;
  readonly spec: SecretSpec;
}

export type SettingsOf<S extends { readonly [key: string]: AnySettingSpec }> = {
  readonly [K in keyof S & string]: S[K] extends SettingSpec<infer A, string, infer _Row>
    ? SettingRef<A, K, S[K]>
    : SecretRef<K>;
};

const SETTING_KEY = /^[a-z][A-Za-z0-9]{0,63}$/;

type DeclaredSettings = Readonly<Record<string, SettingRef<unknown> | SecretRef>>;
/** Where the build's declaration reader hears each `defineSettings` a
 * quark's backend makes as it loads, from any copy of the kit in its process
 * (the backend bundles its own): none is kept unless it asks. */
const DECLARED: unique symbol = Symbol.for("matter.declared-settings") as never;

/** Each `defineSettings` made in this process from now on, as it is made:
 * the build reads them beside `defineQuark`'s own. */
export function hearDeclaredSettings(): readonly DeclaredSettings[] {
  const declared: DeclaredSettings[] = [];
  (globalThis as { [DECLARED]?: DeclaredSettings[] })[DECLARED] = declared;
  return declared;
}

/**
 * The quark's settings, each a row on its settings page and in Matter's
 * settings search. Matter keeps their values in the quark's own
 * `settings.json`, and writes and resets them.
 *
 * ```ts
 * export const settings = defineSettings({
 *   compact: Setting.toggle({ title: "Compact rows", help: "…", default: false }),
 * })
 * ```
 */
export function defineSettings<const S extends { readonly [key: string]: AnySettingSpec }>(
  specs: S,
): SettingsOf<S> {
  const made = Object.freeze(
    Object.fromEntries(
      Object.entries(specs).map(([key, spec]) => {
        if (!SETTING_KEY.test(key))
          throw new TypeError(`A setting's key is camelCase: ${JSON.stringify(key)} isn't`);
        // Matter's settings service writes and resets by these names.
        if (key === "set" || key === "reset")
          throw new TypeError(
            `"${key}" is Matter's name for writing settings: name it another way`,
          );
        if ("schema" in spec && !Schema.is(spec.schema)(spec.default))
          throw new TypeError(`${key}'s default isn't one of its values`);
        return [key, Object.freeze({ kind: "schema" in spec ? "setting" : "secret", key, spec })];
      }),
    ),
  ) as DeclaredSettings;
  (globalThis as { [DECLARED]?: DeclaredSettings[] })[DECLARED]?.push(made);
  return made as never;
}

/** Matter's generated hook; secrets remain in Matter's store. */
export function settingsService(
  settings: Readonly<Record<string, SettingRef<unknown> | SecretRef>>,
) {
  const rows = Object.values(settings).filter(
    (ref): ref is SettingRef<unknown> => ref.kind === "setting",
  );
  if (!rows.length) return undefined;
  const key = Schema.Literals(rows.map((ref) => ref.key));
  const members: Members = {
    ...Object.fromEntries(rows.map((ref) => [ref.key, ref.spec.schema])),
    // The setter checks the selected row, so its title and schema's reason
    // reach every caller, rather than the union's diagnosis of every row.
    set: { input: { key, value: Schema.Json } },
    reset: { input: { key } },
  };
  return matterService("settings", members);
}
