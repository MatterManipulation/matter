// biome-ignore-all lint/suspicious/noExplicitAny: a command runs a method of any answer and failures

import type * as Schema from "effect/Schema";
import type { MethodRef } from "./service.ts";
import { parseShortcut, sameChord } from "./shortcuts.ts";
import type { PlaceRef } from "./views.ts";

interface CommandBase {
  /** What the palette and the Shortcuts settings call it. */
  readonly title: string;
  /** The keys that run it while one of the quark's windows is in front, as
   * Matter writes them ("Mod+K", "Alt+Shift+ArrowUp"; Mod is ⌘ on a Mac,
   * Ctrl elsewhere): each holds Mod, Ctrl or Alt, or is a function key. The
   * person can bind it to others in Settings → General → Shortcuts. */
  readonly keys: readonly string[];
  /** It runs while a text field has focus too. */
  readonly inFields?: true;
}

/** What a command does: runs a method that takes no input, opens a view, or,
 * with neither, is a window's own command, handled by `useCommand`. */
export type CommandSpec =
  | (CommandBase & { readonly run: MethodRef<void, any, any>; readonly open?: never })
  | (CommandBase & {
      readonly open: { readonly view: PlaceRef; readonly params?: unknown };
      readonly run?: never;
    })
  | (CommandBase & { readonly run?: never; readonly open?: never });

/** A command, by its key. `Window` is true for a window's own command;
 * `Service` is the service whose method it runs, which `defineQuark` checks
 * the quark lists. */
export interface CommandRef<
  Key extends string = string,
  Window extends boolean = boolean,
  Service extends string = string,
> {
  readonly "~matter/runs"?: Service;
  readonly kind: "command";
  readonly key: Key;
  readonly window: Window;
  readonly spec: CommandSpec;
}

export type CommandsOf<C extends { readonly [key: string]: CommandSpec }> = {
  readonly [K in keyof C & string]: CommandRef<
    K,
    C[K] extends { readonly run: object } | { readonly open: object } ? false : true,
    C[K] extends { readonly run: MethodRef<any, any, any, infer S> } ? S : never
  >;
};

export const COMMAND_KEY = /^[a-z][A-Za-z0-9]{0,63}$/;

/** What bounds a quark's commands, as its built manifest lists them for the
 * palette and Settings → General → Shortcuts. */
export const COMMAND_LIMITS = {
  commands: 100,
  titleChars: 80,
  /** The default keys one command takes, and each one's length as written. */
  keys: 4,
  keyChars: 40,
} as const;

/**
 * The quark's commands: each in the palette, bound to its keys through
 * Matter's Shortcuts.
 *
 * ```ts
 * export const commands = defineCommands({
 *   refresh: { title: "Check now", keys: ["Mod+R"], run: Watch.checkNow },
 *   focusSearch: { title: "Search", keys: ["Mod+F"] }, // useCommand(commands.focusSearch, …)
 * })
 * ```
 */
export function defineCommands<const C extends { readonly [key: string]: CommandSpec }>(
  specs: C & {
    readonly [K in keyof C]: C[K] extends {
      readonly open: { readonly view: infer V extends PlaceRef };
    }
      ? {
          readonly open: Record<string, never> extends Schema.Codec.Encoded<V["params"]>
            ? { readonly params?: Schema.Codec.Encoded<V["params"]> }
            : { readonly params: Schema.Codec.Encoded<V["params"]> };
        }
      : unknown;
  },
): CommandsOf<C> {
  const taken: { key: string; chord: Exclude<ReturnType<typeof parseShortcut>, string> }[] = [];
  return Object.freeze(
    Object.fromEntries(
      Object.entries(specs).map(([key, spec]) => {
        for (const text of spec.keys) {
          const chord = parseShortcut(text);
          if (typeof chord === "string") throw new TypeError(`${key}'s keys: ${chord}`);
          // The same keys on a Mac or elsewhere, where Ctrl is Mod.
          const twin = taken.find(
            (other) => sameChord(other.chord, chord, true) || sameChord(other.chord, chord, false),
          );
          if (twin) throw new TypeError(`${key} and ${twin.key} both take ${text}`);
          taken.push({ key, chord });
        }
        if (!COMMAND_KEY.test(key))
          throw new TypeError(`A command's key is camelCase: ${JSON.stringify(key)} isn't`);
        if (spec.run && spec.open)
          throw new TypeError(`${key} both runs a method and opens a view`);
        return [
          key,
          Object.freeze({ kind: "command", key, window: !spec.run && !spec.open, spec }),
        ];
      }),
    ),
  ) as never;
}
