import type * as Schema from "effect/Schema";
import { inputJsonSchema } from "./build/wire-json-schema.ts";
import type { QuarkManifest } from "./contracts.ts";
import type { Wire, WireFields } from "./service.ts";

/** One place inside a quark's window. `params` says which exact place: its
 * schema types the quark's UI, checks an agent's params before anything
 * opens, and becomes the parameter shape agents see. */
export interface ViewDefinition<
  Params extends Schema.Struct<WireFields> = Schema.Struct<WireFields>,
> {
  title: string;
  params: Params;
  /** Another view, which needs no params: the window's header then shows a
   * back arrow to it while the window shows this one. On a phone Back goes to
   * the window's list instead where that view is the quark's first. */
  parent?: string;
  /** The view has one window: an open of it at any params goes to the
   * window that shows it, which moves there, and opens one only when none does. */
  oneWindow?: true;
}
/** A card: drawn in the conversation under a call of a tool that names it
 * (`card` in `@matter/sdk/backend`), given the call's input and structured
 * result, which these schemas parse as the tool's own do. With `running`,
 * it draws from the moment the call starts, its result undefined until the
 * call answers; otherwise only once it has answered. */
export interface CardDefinition<Input extends Wire = Wire, Result extends Wire = Wire> {
  title: string;
  card: { input: Input; result: Result; running?: true };
}
/** A gluon kind: items the quark offers other quarks to hold (its backend
 * implements `Gluons.of(kind)`, `@matter/sdk/backend`), each drawn by this view's
 * component wherever it is held, given the item's ID. `place` is the window
 * view that shows one item, and `param` (`id` unless named) the param of it
 * that takes the item's ID: the button beside a held item opens the window
 * there. The build checks the place takes a string there and needs no other param. */
export interface GluonDefinition<Place extends string = string> {
  title: string;
  gluon: { place: Place; param?: string };
}
export type ViewDefinitions = Record<string, ViewDefinition | CardDefinition | GluonDefinition>;

/** Each view names itself; backend declarations pass these refs. */
export type ViewRefs<Views extends ViewDefinitions> = {
  readonly [Name in keyof Views & string]: Readonly<Views[Name] & { name: Name }>;
};
export type PlaceRef = ViewDefinition & { readonly name: string };
export type CardRef = CardDefinition & { readonly name: string };

/** The views that are places in a window, by name. */
export type WindowViewName<Views extends ViewDefinitions> = {
  [Name in keyof Views & string]: Views[Name] extends ViewDefinition ? Name : never;
}[keyof Views & string];
/** The views that are cards, by name. */
export type CardViewName<Views extends ViewDefinitions> = {
  [Name in keyof Views & string]: Views[Name] extends CardDefinition ? Name : never;
}[keyof Views & string];
/** The views that are gluon kinds, by name. */
export type GluonViewName<Views extends ViewDefinitions> = {
  [Name in keyof Views & string]: Views[Name] extends GluonDefinition ? Name : never;
}[keyof Views & string];
/** The params a window view takes, as its callers give them. */
type ParamsIn<View> =
  View extends ViewDefinition<infer Params> ? Schema.Codec.Encoded<Params> : never;

export type Navigate<Views extends ViewDefinitions> = <Name extends WindowViewName<Views>>(
  view: Name,
  params: ParamsIn<Views[Name]>,
) => void;

/** Brings the person to a place in another of the quark's windows; `mini`
 * makes that window the small one floating above the others. */
export type Open<Views extends ViewDefinitions> = <Name extends WindowViewName<Views>>(
  view: Name,
  params: ParamsIn<Views[Name]>,
  options?: { readonly mini?: boolean },
) => void;

/** A view as the installed manifest carries it: its params as JSON Schema. */
export type ManifestViews = NonNullable<QuarkManifest["views"]>;
/** The cards as the installed manifest carries them. */
export type ManifestCards = NonNullable<QuarkManifest["cards"]>;
/** The gluon kinds as the installed manifest carries them. */
export type ManifestGluons = NonNullable<QuarkManifest["gluons"]>;

export const VIEW_NAME = /^[a-z][a-z0-9-]{0,63}$/;

type AnyView = ViewDefinitions[string];
export const isCardView = (view: AnyView): view is CardDefinition => "card" in view;
export const isGluonView = (view: AnyView): view is GluonDefinition => "gluon" in view;
export const isPlaceView = (view: AnyView): view is ViewDefinition => "params" in view;

/** A quark's views, defined once, in `ui/views.ts`: the places of its window,
 * its cards and its gluon kinds. The build writes them into the installed
 * manifest, and `defineUi` in `./ui.ts` draws each view's component, typed by them. */
export function defineViews<const Views extends ViewDefinitions>(
  views: Views & {
    [Name in keyof Views]: Views[Name] extends ViewDefinition
      ? { parent?: Exclude<WindowViewName<Views>, Name> }
      : Views[Name] extends GluonDefinition
        ? { gluon: { place: WindowViewName<Views>; param?: string } }
        : unknown;
  },
): ViewRefs<Views> {
  for (const [name, view] of Object.entries(views)) {
    if (!VIEW_NAME.test(name)) throw new TypeError(`View name ${name} is not a lowercase word`);
    if (!view.title.trim()) throw new TypeError(`View ${name} needs a title`);
  }
  return Object.freeze(
    Object.fromEntries(
      Object.entries(views).map(([name, view]) => [name, Object.freeze({ ...view, name })]),
    ),
  ) as unknown as ViewRefs<Views>;
}

/** The build's projection of the window's places: each one's title and its
 * params as JSON Schema, as the view takes them, so a param with a default may
 * be left out; a key the view doesn't know is still refused. Cards and gluon
 * kinds are no places, and none is here; undefined with no place. */
export function viewsManifest(views: ViewDefinitions): ManifestViews | undefined {
  const places = Object.entries(views).flatMap(([name, view]) =>
    isPlaceView(view) ? [[name, view] as const] : [],
  );
  if (!places.length) return undefined;
  return Object.fromEntries(
    places.map(([name, view]) => {
      const params = inputJsonSchema(
        view.params,
        Object.keys(view.params.fields).length,
        `View ${name} params`,
      );
      return [
        name,
        {
          title: view.title,
          params,
          ...(view.parent === undefined ? {} : { parent: view.parent }),
          ...(view.oneWindow ? { oneWindow: true as const } : {}),
        },
      ];
    }),
  );
}

/** The build's projection of the cards: each one's title; undefined with none. */
export function cardsManifest(views: ViewDefinitions): ManifestCards | undefined {
  const cards = Object.entries(views).flatMap(([name, view]) =>
    isCardView(view)
      ? [
          [
            name,
            { title: view.title, ...(view.card.running ? { running: true as const } : {}) },
          ] as const,
        ]
      : [],
  );
  return cards.length ? Object.fromEntries(cards) : undefined;
}

/** The build's projection of the gluon kinds: each one's title, the place
 * that shows one item and the param of it that takes the ID, which the
 * manifest's check holds; undefined with none. */
export function gluonsManifest(views: ViewDefinitions): ManifestGluons | undefined {
  const kinds = Object.entries(views).flatMap(([name, view]) =>
    isGluonView(view)
      ? [
          [
            name,
            { title: view.title, place: view.gluon.place, param: view.gluon.param ?? "id" },
          ] as const,
        ]
      : [],
  );
  return kinds.length ? Object.fromEntries(kinds) : undefined;
}

/** The mark `defineUi` (`./ui.ts`) sets on a quark renderer's default export:
 * the views it draws, as the manifest carries them, or none for a quark with
 * no window, its cards and its gluon kinds, or none. Matter's window
 * loader refuses a renderer without it. */
export const QUARK_UI = Symbol.for("matter.quark-ui");
export type QuarkUiMark = {
  views: ManifestViews | null;
  cards: ManifestCards | null;
  gluons: ManifestGluons | null;
};

/** The places a quark's windows can show, as its build wrote them; a quark
 * without a window has none. */
export function viewsOf(manifest: Pick<QuarkManifest, "views">): ManifestViews {
  return manifest.views ?? {};
}

/** Whether `view` is a place that opens with no params: what `RunOn` shows
 * on another computer. */
export function opensEmpty(views: ManifestViews, view: string): boolean {
  const params = views[view]?.params as { readonly required?: readonly string[] } | undefined;
  return params !== undefined && !params.required?.length;
}
