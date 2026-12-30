import { useAtomValue } from "@effect/atom-react/Hooks";
import {
  Button,
  Icon,
  MenuField,
  ProblemNotice,
  RangeField,
  Segmented,
  SettingRow,
  SettingsCard,
  Switch,
  useInHand,
} from "@matter/ui";
import { type CSSProperties, useEffect, useId, useState } from "react";
import { glassPreset, withMode, withTheme } from "../contract/look.ts";
import {
  type Appearance,
  GLASS_PRESETS,
  type Glass,
  MARK_SIZE,
  resolveTheme,
  type ThemeRecord,
  type Themes,
  themeName,
} from "../sdk/appearance.ts";
import { backgroundKey } from "../sdk/backgrounds.ts";
import type { QuarkDescriptor } from "../sdk/contracts.ts";
import { FONTS, type FontChoice, fontStack, resolveFont } from "../sdk/fonts.ts";
import type { BackgroundCatalogue } from "./backgrounds.tsx";
import { loadFont } from "./fonts.ts";
import { QuarkRow } from "./QuarksPanel.tsx";
import { Advanced, Setting } from "./settings/Setting.tsx";
import { savedAppearanceAtom, themeCatalogueAtom } from "./shell/appearance.ts";
import { NOWHERE } from "./shell/connection.tsx";
import { quarkAskedAtom, quarkRefusedAtom, setQuarkEnabledAtom } from "./shell/quark-requests.ts";
import { connectionsAtom } from "./shell/registry.tsx";
import { useRequest } from "./shell/use-request.ts";

/** The picker's value for no background: the theme's plain backdrop colour. */
const NONE = "";
const MODES = [
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
] as const;
const FONT_GROUPS = [
  { group: "sans", title: "Sans" },
  { group: "mono", title: "Monospace" },
  { group: "pixel", title: "Pixel titles" },
] as const;
const SHAPES = [
  { value: "rounded", label: "Rounded" },
  { value: "square", label: "Square" },
] as const;
const DENSITIES = [
  { value: "comfortable", label: "Comfortable" },
  { value: "compact", label: "Compact" },
] as const;

/** A theme as itself: its five colours on its own background. */
function Swatch({ theme }: { theme: ThemeRecord }) {
  const { palette } = theme;
  return (
    <span
      className="appearance-swatch"
      style={{ "--swatch-bg": palette.background } as CSSProperties}
    >
      {(["accent", "green", "yellow", "red", "blue"] as const).map((key) => (
        <i key={key} style={{ background: palette[key] }} />
      ))}
    </span>
  );
}

/** Glass's four settings, each on its own slider. */
function GlassSliders({
  glass,
  onChange,
}: {
  glass: Glass;
  /** `live` while a slider moves: paint it, and save once it rests. */
  onChange(glass: Glass, live?: boolean): void;
}) {
  const slider = (
    label: string,
    shown: string,
    props: { min: number; max: number; step: number; value: number },
    change: (value: number) => void,
  ) => (
    <label className="appearance-slider">
      <span>
        {label}
        <b>{shown}</b>
      </span>
      <RangeField
        {...props}
        onChange={(event) => change(Number(event.target.value))}
        aria-label={label}
      />
    </label>
  );
  return (
    <div className="appearance-glass">
      {slider("Blur", `${glass.blur} px`, { min: 0, max: 24, step: 1, value: glass.blur }, (blur) =>
        onChange({ ...glass, blur }, true),
      )}
      {slider(
        "Brightness behind",
        `${glass.brightness.toFixed(2)}×`,
        { min: 0.8, max: 2, step: 0.05, value: glass.brightness },
        (brightness) => onChange({ ...glass, brightness }, true),
      )}
      {slider(
        "Saturation",
        `${glass.saturation.toFixed(2)}×`,
        { min: 1, max: 2, step: 0.05, value: glass.saturation },
        (saturation) => onChange({ ...glass, saturation }, true),
      )}
      {slider(
        "Tint",
        `${Math.round(glass.density * 100)}%`,
        { min: 0.3, max: 1, step: 0.01, value: glass.density },
        (density) => onChange({ ...glass, density }, true),
      )}
    </div>
  );
}

/** Dark or light, as its own row: pressing the other side chooses its first theme. */
function ModeChoice({
  appearance,
  themes,
  onChange,
}: {
  appearance: Appearance;
  themes: Themes;
  onChange(next: Appearance): void;
}) {
  const mode = resolveTheme({ themes }, appearance.theme).theme.palette.mode;
  return (
    <Segmented
      label="Dark or light"
      value={mode}
      options={MODES}
      // The other mode's last theme, as it was left.
      onChange={(side) => onChange(withMode(appearance, themes, side))}
    />
  );
}

/** The chosen side's themes in one menu, each as its swatch. */
function ThemeMenu({
  name,
  appearance,
  themes,
  shipped,
  onSelect,
  onPreview,
}: {
  name: string;
  appearance: Appearance;
  themes: Themes;
  /** The quarks Matter comes with: a theme of theirs is Matter's own. */
  shipped: readonly QuarkDescriptor[];
  onSelect(id: string): void;
  onPreview(id: string | undefined): void;
}) {
  const chosen = resolveTheme({ themes }, appearance.theme).theme;
  const mode = chosen.palette.mode;
  const supplier = ({ quark }: ThemeRecord) =>
    quark && !shipped.some((own) => own.manifest.id === quark.id) ? quark.title : undefined;
  return (
    <MenuField
      label={name}
      value={chosen.id}
      options={themes
        .filter((theme) => theme.palette.mode === mode)
        .map((theme) => ({
          value: theme.id,
          label: theme.name,
          description: supplier(theme),
          look: <Swatch theme={theme} />,
        }))}
      onChange={onSelect}
      onPreview={onPreview}
    />
  );
}

/** The chosen side's themes in the hand: each as itself in a grid that fills
 * the width, the chosen one ticked. A tap paints it at once. */
function ThemeGrid({
  name,
  appearance,
  themes,
  onSelect,
}: {
  name: string;
  appearance: Appearance;
  themes: Themes;
  onSelect(id: string): void;
}) {
  const chosen = resolveTheme({ themes }, appearance.theme).theme;
  const group = useId();
  return (
    <fieldset className="appearance-themes" aria-label={name}>
      {themes
        .filter((theme) => theme.palette.mode === chosen.palette.mode)
        .map(({ id, name: title, palette }) => (
          <label key={id} className="appearance-theme">
            <input
              type="radio"
              name={group}
              value={id}
              checked={id === chosen.id}
              onChange={() => onSelect(id)}
            />
            <span
              className="appearance-theme-look"
              style={{ background: palette.background, color: palette.foreground }}
              aria-hidden="true"
            >
              <span>Aa</span>
              <span className="appearance-theme-colours">
                {(["accent", "green", "yellow", "red", "blue"] as const).map((key) => (
                  <i key={key} style={{ background: palette[key] }} />
                ))}
              </span>
              {id === chosen.id && <Icon name="check" />}
            </span>
            <span className="appearance-theme-name">{title}</span>
          </label>
        ))}
    </fieldset>
  );
}

/** Every font in one menu by group, each in its own face. They load as the
 * page opens, so the menu draws each as itself. */
function FontMenu({
  name,
  appearance,
  onSelect,
  onPreview,
}: {
  name: string;
  appearance: Appearance;
  onSelect(id: string): void;
  onPreview(id: string | undefined): void;
}) {
  const painted = resolveFont(appearance.font).font;
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let alive = true;
    for (const font of FONTS)
      void loadFont(font).then((loaded) => {
        if (alive && !loaded) setFailed((current) => new Set([...current, font.id]));
      });
    return () => {
      alive = false;
    };
  }, []);
  return (
    <MenuField
      label={name}
      value={painted.id}
      options={FONT_GROUPS.flatMap(({ group, title }) =>
        FONTS.filter((font) => font.group === group).map((font: FontChoice) => ({
          value: font.id,
          label: font.name,
          group: title,
          face: fontStack(font.display ?? font.text),
          description: failed.has(font.id) ? "Couldn't load" : undefined,
        })),
      )}
      onChange={onSelect}
      onPreview={onPreview}
    />
  );
}

/** The installed quarks that bring themes and backgrounds, on
 * the page they feed: what each holds, and its switch, which turns it on the
 * app's own computer, whose quarks these are. */
function AppearanceQuarks({
  quarks,
  onOpen,
}: {
  quarks: readonly QuarkDescriptor[];
  onOpen(id: string): void;
}) {
  const computer = useAtomValue(connectionsAtom).here?.computer.id ?? NOWHERE;
  const hand = useInHand();
  const setEnabled = useRequest(setQuarkEnabledAtom(computer));
  const asked = useAtomValue(quarkAskedAtom);
  const refused = useAtomValue(quarkRefusedAtom);
  const places = quarks.map((quark) => `enable:${quark.installation}` as const);
  const problem = places.map((place) => refused.get(place)).find(Boolean);
  const changing = places.some((place) => asked.has(place));
  return (
    <>
      <ul className="quarks-list">
        {quarks.map((quark) => (
          <QuarkRow
            key={quark.manifest.id}
            title={quark.manifest.title}
            icon={quark.iconUrl}
            onOpen={() => onOpen(quark.manifest.id)}
            detail={
              quark.error ? (
                <span className="quarks-problem">{quark.error}</span>
              ) : (
                !hand && <span className="quarks-summary">{quark.manifest.description}</span>
              )
            }
            actions={
              // While it turns, the switch already shows where it is going.
              <Switch
                label={quark.manifest.title}
                checked={asked.get(`enable:${quark.installation}`)?.on ?? quark.enabled}
                busy={changing}
                onChange={() =>
                  void setEnabled(
                    { id: quark.manifest.id, installation: quark.installation },
                    !quark.enabled,
                  )
                }
              />
            }
          />
        ))}
      </ul>
      {problem && <ProblemNotice className="settings-notice" problem={problem} />}
    </>
  );
}

/** The appearance choices as a page of Settings, each a row. Every change
 * applies at once; a menu shows what each of its choices looks like as the
 * pointer or the keys reach it (`onPreview`, null for the look as it is). */
export function AppearancePanel({
  backgrounds,
  quarks,
  onChange,
  onPreview,
  onReplay,
  onOpenQuark,
}: {
  backgrounds: BackgroundCatalogue;
  /** Every installed quark, including those switched off or failed. */
  quarks: readonly QuarkDescriptor[];
  onOpenQuark(id: string): void;
  /** `live` while a slider moves, so a drag saves once it rests. */
  onChange(appearance: Appearance, live?: boolean): void;
  /** Paints a look without saving it; null paints the saved one again. */
  onPreview(appearance: Appearance | null): void;
  /** Plays the first open again, from its start: none on a device with no
   * computer of its own, whose first open is its app's pairing. */
  onReplay?: (() => void) | undefined;
}) {
  const appearance = useAtomValue(savedAppearanceAtom);
  const hand = useInHand();
  const { themes, notices } = useAtomValue(themeCatalogueAtom);
  const appearanceQuarks = quarks.filter(
    ({ manifest }) => manifest.themes?.length || manifest.backgrounds?.length,
  );
  const set = <Key extends keyof Appearance>(key: Key, value: Appearance[Key], live = false) =>
    onChange({ ...appearance, [key]: value }, live);
  const preview = <Key extends keyof Appearance>(key: Key, value: Appearance[Key] | undefined) =>
    onPreview(value === undefined ? null : { ...appearance, [key]: value });
  const chosen = appearance.backdrop;
  const standing = backgrounds.of(chosen).kind;
  // The one chosen, while no connected computer offers it: by its own name.
  const awaited =
    chosen &&
    standing === "loading" &&
    !backgrounds.choices.some((choice) => choice.key === backgroundKey(chosen))
      ? [{ key: backgroundKey(chosen), ref: chosen, label: themeName(chosen.name) }]
      : [];
  const offered = [...backgrounds.choices, ...awaited];
  const backdropOf = (key: string) => offered.find((choice) => choice.key === key)?.ref ?? null;
  const preset = glassPreset(appearance.glass);
  return (
    <>
      {notices.map((notice) => (
        <p key={notice} className="settings-notice" role="alert">
          {notice}
        </p>
      ))}
      <SettingsCard>
        <SettingRow name="Dark or light">
          <ModeChoice appearance={appearance} themes={themes} onChange={(next) => onChange(next)} />
        </SettingRow>
        <Setting id="theme" stacked={hand}>
          {(name) =>
            hand ? (
              <ThemeGrid
                name={name}
                appearance={appearance}
                themes={themes}
                onSelect={(id) => onChange(withTheme(appearance, themes, id))}
              />
            ) : (
              <ThemeMenu
                name={name}
                appearance={appearance}
                themes={themes}
                shipped={quarks.filter(({ source }) => source.kind === "matter")}
                onSelect={(id) => onChange(withTheme(appearance, themes, id))}
                onPreview={(id) => preview("theme", id)}
              />
            )
          }
        </Setting>
        <Setting id="font">
          {(name) => (
            <FontMenu
              name={name}
              appearance={appearance}
              onSelect={(id) => set("font", id)}
              onPreview={(id) => preview("font", id)}
            />
          )}
        </Setting>
        <Setting
          id="background"
          note={
            standing === "unavailable" && (
              <span role="alert">The background you chose isn't available.</span>
            )
          }
        >
          {(name) => (
            <MenuField
              label={name}
              value={chosen ? backgroundKey(chosen) : NONE}
              options={[
                { value: NONE, label: "None" },
                ...offered.map(({ key, label }) => ({ value: key, label })),
              ]}
              onChange={(key) => set("backdrop", backdropOf(key))}
              onPreview={(key) => preview("backdrop", key === undefined ? key : backdropOf(key))}
            />
          )}
        </Setting>
        <Setting id="glass">
          {(name) => (
            <MenuField
              label={name}
              value={preset?.id ?? "custom"}
              options={[
                ...GLASS_PRESETS.map((entry) => ({
                  value: entry.id as string,
                  label: entry.title,
                })),
                ...(preset ? [] : [{ value: "custom", label: "Custom" }]),
              ]}
              onChange={(id) => {
                const chosen = GLASS_PRESETS.find((entry) => entry.id === id);
                if (chosen) set("glass", { ...chosen.glass });
              }}
              onPreview={(id) =>
                preview(
                  "glass",
                  id === undefined
                    ? undefined
                    : (GLASS_PRESETS.find((entry) => entry.id === id)?.glass ?? appearance.glass),
                )
              }
            />
          )}
        </Setting>
        <Setting id="shape">
          {(name) => (
            <Segmented
              label={name}
              value={appearance.shape}
              options={SHAPES}
              onChange={(value) => set("shape", value)}
            />
          )}
        </Setting>
        <Setting id="density">
          {(name) => (
            <Segmented
              label={name}
              value={appearance.density}
              options={DENSITIES}
              onChange={(value) => set("density", value)}
            />
          )}
        </Setting>
        <Setting id="markSize">
          {(name) => (
            <RangeField
              className="appearance-mark-size"
              aria-label={name}
              min={MARK_SIZE.min}
              max={MARK_SIZE.max}
              step={1}
              value={appearance.mark.size}
              onChange={(event) => set("mark", { size: Number(event.target.value) }, true)}
            />
          )}
        </Setting>
        {onReplay && (
          <Setting id="welcome">
            <Button size="sm" onClick={onReplay}>
              Replay
            </Button>
          </Setting>
        )}
      </SettingsCard>
      {appearanceQuarks.length > 0 && (
        <SettingsCard title="Quarks with themes and backgrounds">
          <AppearanceQuarks quarks={appearanceQuarks} onOpen={onOpenQuark} />
        </SettingsCard>
      )}
      <Advanced page="appearance">
        <Setting id="glassDetails" stacked>
          <GlassSliders
            glass={appearance.glass}
            onChange={(glass, live) => set("glass", glass, live)}
          />
        </Setting>
      </Advanced>
    </>
  );
}
