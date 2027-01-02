import type { WindowLocation } from "@matter/ui";
import { Button, ListState } from "@matter/ui";
import { PlacesContext, WindowRouteContext } from "@matter/ui/host";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  type ComponentType,
  createElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import type { BackgroundProps } from "./backgrounds.ts";
import type { CardProps, CardSurfaceProps } from "./cards.ts";
import type { GluonSurfaceProps, QuarkUi, QuarkViewProps } from "./contracts.ts";
import type { SettingsPageKey } from "./keys.ts";
import type { Wire } from "./service.ts";
import {
  type CardDefinition,
  type CardViewName,
  cardsManifest,
  type GluonViewName,
  gluonsManifest,
  isCardView,
  isGluonView,
  isPlaceView,
  type Navigate,
  QUARK_UI,
  type QuarkUiMark,
  type ViewDefinition,
  type ViewDefinitions,
  viewsManifest,
  type WindowViewName,
} from "./views.ts";
import { bound } from "./window/atoms.ts";

/** What a view's component receives: the window's place, typed by the view,
 * and `close`, which closes this window, absent outside Matter's window. It
 * moves with `useNavigate<typeof views>()` and brings a place forward in
 * another window with `useOpen<typeof views>()`. */
export type PlaceProps<
  Views extends ViewDefinitions,
  Name extends WindowViewName<Views>,
> = QuarkViewProps & {
  params: Views[Name] extends ViewDefinition<infer Params> ? Schema.Schema.Type<Params> : never;
  close?: () => void;
};

/** What a window's `layout` receives: the window's place, typed by its view,
 * the view drawn at it, and what the view itself gets of Matter's (`client`). */
export type LayoutProps<Views extends ViewDefinitions> = QuarkViewProps & {
  place: {
    [Name in WindowViewName<Views>]: { view: Name; params: PlaceProps<Views, Name>["params"] };
  }[WindowViewName<Views>];
  children: ReactNode;
};

/** What a gluon kind's component receives: the `id` of the item it draws,
 * wherever the item is held, as its owner made it, and `open`, which brings
 * the person to a place in the quark's window (the item's own, or one it
 * links to), the window already there or a new one. Its services and live
 * state are its window's. `place` says whether it is a small preview or a
 * pane to use; `framed` leaves the way to its window to Matter. */
export type GluonProps<Views extends ViewDefinitions = ViewDefinitions> = QuarkViewProps & {
  id: GluonSurfaceProps["id"];
  place: GluonSurfaceProps["place"];
  framed: GluonSurfaceProps["framed"];
  open: Navigate<Views>;
};

/** What the card view `Name` receives: its call's input and result, typed
 * by its schemas; a `running` card's result is undefined until its call answers. */
export type CardPropsOf<Views extends ViewDefinitions, Name extends CardViewName<Views>> =
  Views[Name] extends CardDefinition<infer Input, infer Result>
    ? Views[Name]["card"] extends { running: true }
      ? CardProps<Schema.Schema.Type<Input>, Schema.Schema.Type<Result> | undefined>
      : CardProps<Schema.Schema.Type<Input>, Schema.Schema.Type<Result>>
    : never;

/** What a quark's UI gives besides its views: a component for each settings
 * page (by the ID quark.json's `settingsPages` gives it) and background
 * quark.json names, which Matter checks when the window loads, and a
 * Controller. */
interface UiParts {
  settingsPages?: Readonly<Record<SettingsPageKey, ComponentType<QuarkViewProps>>>;
  backgrounds?: Readonly<Record<string, ComponentType<BackgroundProps>>>;
  /** Mounted once while the quark runs, window open or not, and only in
   * Matter's own window of its computer (never a browser page of it, a phone
   * or for another computer's run), for what the backend asks of a window,
   * such as drawing with a browser library. Keep nothing a page made in it:
   * send that with `useLastingCall`. */
  Controller?: ComponentType<QuarkViewProps>;
}

/** A component for each view: a window's places, its cards and its gluon kinds. */
type ViewComponents<Views extends ViewDefinitions> = {
  [Name in CardViewName<Views>]: ComponentType<CardPropsOf<Views, Name>>;
} & {
  [Name in GluonViewName<Views>]: ComponentType<GluonProps<Views>>;
} & { [Name in WindowViewName<Views>]: ComponentType<PlaceProps<Views, Name>> };

/** What `defineUi` takes: with `views` from `ui/views.ts`, a component for
 * each of them, a quark's window being its places, and a `layout` round them
 * where they share one; without, the parts of a quark that has no window. */
export type UiDefinition<Views extends ViewDefinitions | undefined> = UiParts &
  (Views extends ViewDefinitions
    ? {
        views: Views;
        components: ViewComponents<Views>;
        layout?: ComponentType<LayoutProps<Views>>;
      }
    : { views?: undefined; components?: undefined; layout?: undefined });

/** What `defineUi` answers: a window's `View` is there whenever its views
 * have a place. */
export type DefinedUi<Views extends ViewDefinitions | undefined> = Views extends ViewDefinitions
  ? [WindowViewName<Views>] extends [never]
    ? QuarkUi
    : QuarkUi & { readonly View: ComponentType<QuarkViewProps> }
  : QuarkUi;

/**
 * A quark's renderer, which `ui/index.tsx` default-exports: Matter holds each
 * window's place and draws the component of its view with the params, so what
 * a window shows is always the place Matter reports; a component moves only
 * through `useNavigate`. The component stays mounted while only the params
 * change, so drafts and focus survive; a `layout`, drawn round every place,
 * stays while the view inside it changes too. A new window opens at the first
 * view with no params, so that view's params are all optional. Pass the `views`
 * of `ui/views.ts`, the ones the build read.
 */
export function defineUi<const Views extends ViewDefinitions | undefined = undefined>(
  ui: UiDefinition<Views>,
): DefinedUi<Views> {
  const { views, components, layout, settingsPages, backgrounds, Controller } = ui as UiParts & {
    views?: ViewDefinitions;
    components?: Record<string, unknown>;
    layout?: Layout;
  };
  // Only these: a window is drawn by its views' places alone.
  const parts: UiParts = {
    ...(settingsPages ? { settingsPages } : {}),
    ...(backgrounds ? { backgrounds } : {}),
    ...(Controller ? { Controller } : {}),
  };
  return (
    views
      ? drawViews(views, { ...parts, components: components ?? {}, layout })
      : mark(parts, { views: null, cards: null, gluons: null })
  ) as DefinedUi<Views>;
}

/** A quark's `layout` as Matter draws it, its place no longer typed by the view. */
type Layout = ComponentType<QuarkViewProps & { place: WindowLocation; children: ReactNode }>;

function drawViews(
  views: ViewDefinitions,
  ui: UiParts & { components?: Record<string, unknown>; layout?: Layout | undefined },
): QuarkUi {
  const { components = {}, layout, ...parts } = ui;
  for (const name of Object.keys(components))
    if (!views[name])
      throw new TypeError(`defineUi has a component for ${name}, which isn't a view`);
  const cards = Object.fromEntries(
    Object.entries(views).flatMap(([name, view]) =>
      isCardView(view) ? [[name, drawCard(name, view, components[name])] as const] : [],
    ),
  );
  const places = Object.fromEntries(
    Object.entries(views).flatMap(([name, view]) => (isPlaceView(view) ? [[name, view]] : [])),
  ) as Record<string, ViewDefinition>;
  const gluons = Object.fromEntries(
    Object.entries(views).flatMap(([name, view]) =>
      isGluonView(view) ? [[name, drawGluon(name, places, components[name])] as const] : [],
    ),
  );
  const marked = {
    views: viewsManifest(views) ?? null,
    cards: cardsManifest(views) ?? null,
    gluons: gluonsManifest(views) ?? null,
  };
  // No places: the quark has no window.
  if (!Object.keys(places).length) return mark({ ...parts, cards, gluons }, marked);
  return mark({ ...parts, cards, gluons, View: drawPlaces(places, components, layout) }, marked);
}

/** The card view `name`'s component, given what Matter keeps of a call: the
 * input and result parsed by its schemas, or, when they no longer fit, why. */
function drawCard(
  name: string,
  view: CardDefinition,
  component: unknown,
): ComponentType<CardSurfaceProps> {
  if (!component) throw new TypeError(`View ${name} has no component in defineUi`);
  const Component = component as ComponentType<Record<string, unknown>>;
  // biome-ignore lint/correctness/noComponentHookFactories: defineUi makes it once, as its module loads, never while rendering
  function Card({ input, result, ...props }: CardSurfaceProps) {
    const parsedInput = decoded(view.card.input, input);
    // A running card's call hasn't answered yet.
    const parsedResult =
      result === undefined && view.card.running
        ? Option.some(undefined)
        : decoded(view.card.result, result);
    if (Option.isNone(parsedInput) || Option.isNone(parsedResult))
      return createElement(
        ListState as ComponentType<{ tone: "danger"; children?: ReactNode }>,
        { tone: "danger" },
        "This result can no longer be shown.",
      );
    return createElement(Component, {
      ...props,
      input: parsedInput.value,
      result: parsedResult.value,
    });
  }
  return Card;
}

// Struct({}) accepts any non-null value; its object shape still matters at the boundary.
const strictObject = (schema: Wire): Wire =>
  schema.ast._tag === "Objects" &&
  !schema.ast.encoding &&
  !schema.ast.propertySignatures.length &&
  !schema.ast.indexSignatures.length
    ? Schema.Record(Schema.String, Schema.Never).pipe(Schema.decodeTo(schema))
    : schema;
const decoded = (schema: Wire, value: unknown) =>
  Schema.decodeUnknownOption(strictObject(schema), { onExcessProperty: "error" })(value);

/** A place of the quark's window, its params parsed by its view. */
function placeIn(
  places: Record<string, ViewDefinition>,
  view: string,
  params: unknown,
): WindowLocation {
  const definition = places[view];
  if (!definition) throw new Error(`Unknown view: ${view}`);
  Schema.decodeUnknownSync(strictObject(definition.params), { onExcessProperty: "error" })(params);
  // The route retains wire params; the component decodes them once when drawn.
  return { view, params };
}

/** A gluon kind's component, whose `open` takes a place as a place's does. */
function drawGluon(
  name: string,
  places: Record<string, ViewDefinition>,
  component: unknown,
): ComponentType<GluonSurfaceProps> {
  if (!component) throw new TypeError(`View ${name} has no component in defineUi`);
  const Component = component as ComponentType<Record<string, unknown>>;
  // biome-ignore lint/correctness/noComponentHookFactories: defineUi makes it once, as its module loads, never while rendering
  function Gluon({ open, ...props }: GluonSurfaceProps) {
    const go = useCallback(
      (view: string, params: unknown) => open(placeIn(places, view, params)),
      [open],
    );
    return createElement(Component, { ...props, open: go });
  }
  return Gluon;
}

/** The window's view: the component of the place Matter holds for it, in the
 * quark's `layout` where it gives one. */
function drawPlaces(
  views: Record<string, ViewDefinition>,
  components: Record<string, unknown>,
  layout: Layout | undefined,
): ComponentType<QuarkViewProps> {
  const names = Object.keys(views);
  for (const name of names)
    if (!components[name]) throw new TypeError(`View ${name} has no component in defineUi`);
  const [startView] = names;
  if (!startView || !views[startView] || Option.isNone(decoded(views[startView].params, {})))
    throw new TypeError(
      `A new window opens at the first view, ${startView}, with no params; make its params optional`,
    );
  const start: WindowLocation = { view: startView, params: {} };
  // biome-ignore lint/correctness/noComponentHookFactories: defineUi makes it once, as its module loads, never while rendering
  function View(props: QuarkViewProps) {
    const route = useContext(WindowRouteContext);
    // Outside a Matter window, in a test say, the place is the component's own.
    const [own, setOwn] = useState<WindowLocation | null>(null);
    const location = route ? route.location : own;
    const move = route ? route.navigate : setOwn;
    // Outside a Matter window there is no other window: it moves this one.
    const elsewhere = route ? route.open : setOwn;
    const navigate = useCallback(
      (view: string, params: unknown) => move(placeIn(views, view, params)),
      [move],
    );
    const open = useCallback(
      (view: string, params: unknown, options?: { readonly mini?: boolean }) =>
        elsewhere(placeIn(views, view, params), options),
      [elsewhere],
    );
    const close = route?.close;
    // What `useNavigate` and `useOpen` move outside an `On`: this window's places.
    const places = useMemo(
      () => ({
        place: (view: string, params: unknown) => placeIn(views, view, params),
        navigate,
        open,
      }),
      [navigate, open],
    );
    // A window with no place yet opens at the start, and Matter records it.
    // A layout effect runs before the view's own effects, so a view that
    // moves on from the start (to its first page, say) isn't overwritten.
    useLayoutEffect(() => {
      if (!location) move(start);
    }, [location, move]);
    const current = location ?? start;
    const definition = views[current.view];
    const parsed = definition && decoded(definition.params, current.params);
    if (!definition || !parsed || Option.isNone(parsed))
      return createElement(
        // Its children are the arguments after the props.
        ListState as ComponentType<{ tone: "danger"; children?: ReactNode }>,
        { tone: "danger" },
        "This page can no longer be opened. ",
        createElement(
          Button,
          { size: "sm", onClick: () => move(start) },
          `Open ${views[start.view]?.title ?? start.view}`,
        ),
      );
    const Component = components[current.view] as ComponentType<Record<string, unknown>>;
    const drawn = createElement(Component, {
      key: current.view,
      ...props,
      params: parsed.value,
      ...(close ? { close } : {}),
    });
    return createElement(
      PlacesContext.Provider,
      { value: places },
      layout
        ? createElement(
            layout as ComponentType<QuarkViewProps & { place: WindowLocation }>,
            { ...props, place: { view: current.view, params: parsed.value } },
            drawn,
          )
        : drawn,
    );
  }
  return View;
}

/** Each component bound to its run's registry, which its hooks read. */
const each = <C>(components: Readonly<Record<string, C>> | undefined) =>
  components &&
  (Object.fromEntries(
    Object.entries(components).map(([name, component]) => [name, bound(component as never)]),
  ) as Readonly<Record<string, C>>);

function mark(ui: QuarkUi, value: QuarkUiMark): QuarkUi {
  const marked: QuarkUi = {
    ...ui,
    ...(ui.View ? { View: bound(ui.View as never) as QuarkUi["View"] } : {}),
    ...(ui.Controller
      ? { Controller: bound(ui.Controller as never) as QuarkUi["Controller"] }
      : {}),
    ...(ui.settingsPages ? { settingsPages: each(ui.settingsPages) } : {}),
    ...(ui.backgrounds ? { backgrounds: each(ui.backgrounds) } : {}),
    ...(ui.cards ? { cards: each(ui.cards) } : {}),
    ...(ui.gluons ? { gluons: each(ui.gluons) } : {}),
  };
  Object.defineProperty(marked, QUARK_UI, { value });
  return marked;
}

/**
 * Names the window after what it shows, such as the page it is at: its tab,
 * its title bar and agents read it after the quark's own name ("Terminal ·
 * Home 2"), so it names only the place. The
 * name holds while the window shows the place it was given at; undefined, or
 * a place the component doesn't name, gives the window its quark's name.
 */
export function useWindowName(name: string | undefined): void {
  const route = useContext(WindowRouteContext);
  const location = route?.location;
  useEffect(() => {
    if (location) route?.name?.(name?.trim() || null, location);
  }, [route, location, name]);
}
