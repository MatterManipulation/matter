// A window with one screen, as a quark writes it: one place, `main`, with no
// params. A test that draws a window gives its manifest `ONE_SCREEN_VIEWS`,
// as the build would read them from `ui/views.ts`.
import * as Schema from "effect/Schema";
import type { FunctionComponent } from "react";
import type { QuarkViewProps } from "../src/sdk/contracts.ts";
import { defineUi, type UiDefinition } from "../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";

export const ONE_SCREEN = defineViews({ main: { title: "Main", params: Schema.Struct({}) } });

/** The manifest's `views` for `ONE_SCREEN`. */
export const ONE_SCREEN_VIEWS = viewsManifest(ONE_SCREEN) as NonNullable<
  ReturnType<typeof viewsManifest>
>;

/** `defineUi` for a window whose one place `View` draws, with the other parts given. */
export const oneScreen = ({
  View,
  ...parts
}: Omit<UiDefinition<typeof ONE_SCREEN>, "views" | "components"> & {
  View: FunctionComponent<QuarkViewProps>;
}) => defineUi({ views: ONE_SCREEN, components: { main: View }, ...parts });
