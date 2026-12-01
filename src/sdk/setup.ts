import * as Schema from "effect/Schema";
import type { QuarkManifest } from "./contracts.ts";
import type { PermissionKey, SettingsPageKey } from "./keys.ts";
import type { SecretRef, SettingRef } from "./settings.ts";

const id = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,63}$/),
  Schema.makeFilter((value) => !Object.hasOwn(Object.prototype, value)),
);
const label = (max: number) =>
  Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxCodePoints(max),
    Schema.makeFilter((value) => value === value.trim()),
  );
const needText = {
  label: label(120),
  detail: Schema.optionalKey(label(500)),
  holds: Schema.optionalKey(
    Schema.mutable(Schema.Array(id)).check(Schema.isMinLength(1), Schema.isMaxLength(10)),
  ),
};
const settingKey = Schema.String.check(
  Schema.isPattern(/^[a-z][A-Za-z0-9]{0,63}$/),
  Schema.makeFilter((value) => !Object.hasOwn(Object.prototype, value)),
);
/** Needs as they cross to Matter: a setting by its key. */
export const setupNeedsSchema = Schema.mutable(
  Schema.Array(
    Schema.Union([
      Schema.Struct({ page: id, ...needText }),
      Schema.Struct({ setting: settingKey, ...needText }),
    ]),
  ),
).check(Schema.isMaxLength(20));
interface NeedText {
  readonly label: string;
  readonly detail?: string;
  readonly holds?: PermissionKey[];
}
/** What a quark still needs set up, as Matter keeps and shows it: at one of
 * its settings pages, or at one of its setting rows, by the row's key. */
export type SaidNeed = NeedText &
  (
    | { readonly page: string; readonly setting?: never }
    | { readonly setting: string; readonly page?: never }
  );
/** What a quark still needs set up, as its backend says it (`Setup.needs`):
 * at one of its settings pages, or at a setting's row, the setting named as
 * `Settings.get` takes it. */
export type SetupNeed = NeedText &
  (
    | { readonly page: SettingsPageKey; readonly setting?: never }
    | {
        // biome-ignore lint/suspicious/noExplicitAny: a setting of any value
        readonly setting: SettingRef<any, string, any> | SecretRef;
        readonly page?: never;
      }
  );

/** A need as it crosses to Matter: a setting by its key. */
export function saidNeed(need: SetupNeed): SaidNeed {
  if (need.setting === undefined) return need;
  const { setting, page: _page, ...text } = need;
  return { ...text, setting: setting.key };
}

/** The needs of the whole quark, which Set up offers wherever it shows. */
export const quarkNeeds = (needs: readonly SaidNeed[] | undefined): SaidNeed[] =>
  needs?.filter((need) => !need.holds) ?? [];

/** What keeps allowed action `id` off: the quark's own need first, as every
 * action waits for it, then one that holds `id`. */
export const holdOf = (needs: readonly SaidNeed[] | undefined, id: string): SaidNeed | undefined =>
  needs?.find((need) => !need.holds) ??
  needs?.find((need) => need.holds?.some((held) => held === id));

/** Why `needs` don't fit the quark: a page, a setting or an allowed action
 * its quark.json doesn't declare. */
export function setupProblem(
  needs: readonly SaidNeed[],
  manifest: Pick<QuarkManifest, "settingsPages" | "settingRows" | "permissions">,
): string | undefined {
  const pages = new Set(manifest.settingsPages?.map(({ id }) => id));
  const rows = new Set(manifest.settingRows?.map(({ key }) => key));
  const actions = new Set(manifest.permissions?.map(({ id }) => id));
  for (const need of needs) {
    if (need.page !== undefined && !pages.has(need.page))
      return `"${need.label}" is set up on ${need.page}, a settings page quark.json doesn't declare`;
    if (need.setting !== undefined && !rows.has(need.setting))
      return `"${need.label}" is set up at ${need.setting}, a setting quark.json doesn't declare`;
    const unknown = need.holds?.find((id) => !actions.has(id));
    if (unknown) return `"${need.label}" holds ${unknown}, a permission quark.json doesn't declare`;
  }
  return undefined;
}

/** The tab of a quark's page in Settings that draws its setting rows. */
export const ROWS_TAB = ":settings";

/** Where a need is set up, as Set up goes there and an agent reads it: the
 * quark's Settings tab, at the settings page it names by the page's ID (`tab`)
 * or at the row it names, by its key and title. `title` is the tab's name. */
export interface NeedPlace {
  readonly tab: string;
  readonly title: string;
  readonly row?: string;
  readonly rowTitle?: string;
}

/** Where `need` is set up: its quark's Settings tab, at the settings page or
 * the row it names; none when its quark doesn't declare it. */
export function placeOf(
  need: Pick<SaidNeed, "setting" | "page">,
  manifest: Pick<QuarkManifest, "settingsPages" | "settingRows">,
): NeedPlace | undefined {
  if (need.setting !== undefined) {
    const row = manifest.settingRows?.find((each) => each.key === need.setting);
    return row && { tab: ROWS_TAB, title: "Settings", row: row.key, rowTitle: row.title };
  }
  const page = manifest.settingsPages?.find((each) => each.id === need.page);
  return page && { tab: page.id, title: "Settings" };
}
