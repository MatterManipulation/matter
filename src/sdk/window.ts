/** Window rendering, calls and live service values. */

export type { ThemePalette } from "./appearance.ts";
export type { BackgroundClock, BackgroundProps } from "./backgrounds.ts";
export type { CardProps } from "./cards.ts";
export type { ComputerIcon } from "./computer-icons.ts";
export type { QuarkClient, QuarkViewProps } from "./contracts.ts";
export { type LoopbackPort, useLoopbackPort } from "./loopback-port.ts";
export { LoopbackView } from "./loopback-view.tsx";
export type { CardCaller } from "./tool-caller.ts";
export type {
  CardPropsOf,
  DefinedUi,
  GluonProps,
  LayoutProps,
  PlaceProps,
  UiDefinition,
} from "./ui.ts";
export { defineUi, useWindowName } from "./ui.ts";
export { useMatterVariables } from "./use-matter-variables.ts";
export type { CardDefinition, GluonDefinition, Navigate, Open, ViewDefinitions } from "./views.ts";
export { defineViews } from "./views.ts";
export { WebSurface, type WebSurfaceRef } from "./web-surface.tsx";
export type { CallProblem } from "./window/atoms.ts";
export {
  type Computer,
  type Everywhere,
  type EverywhereRead,
  type EverywhereReady,
  NotReached,
  On,
  OnEach,
  type Unreached,
  useComputer,
  useEverywhere,
  useHere,
  useNavigate,
  useOpen,
  useUnreached,
} from "./window/everywhere.tsx";
export type { CallHandle, Ran, Read } from "./window/hooks.ts";
export {
  useCall,
  useCommand,
  useLive,
  useRead,
  useSetting,
} from "./window/hooks.ts";
export { type Lasted, type LastingCall, useLastingCall } from "./window/lasting.ts";
