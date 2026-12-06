import { useLayoutEffect, useMemo, useRef } from "react";
import type { QuarkDescriptor } from "../sdk/contracts.ts";
import type { DesktopBridge } from "../sdk/desktop.ts";
import {
  GLUON_SEARCH_SUPERSEDED,
  type GluonAddress,
  type GluonRef,
  gluonSearchReach,
} from "../sdk/gluons.ts";
import { problemOf } from "../sdk/problems.ts";
import { quarkStanding } from "../sdk/quark-standing.ts";
import type { GluonHost, GluonQuark, GluonShowing } from "../ui/gluons/host.ts";
import { QUARKS_GLYPH_URL } from "./nav-icon.tsx";
import type { PageGluonState, PageGluons } from "./page-gluons.ts";
import { gluonPlace, QuarkGluon, type SlotPlace } from "./ViewSlot.tsx";

/** The most gluons the picker asks each quark for. */
export const PICKER_PAGE = 20;

/** Where `gluon` stands, as its row says it: its quark as installed and
 * running now, and its owner's last answer, null until it answers. */
export function gluonShowing(
  gluon: GluonRef,
  quark: QuarkDescriptor | undefined,
  state: PageGluonState | null,
): GluonShowing {
  // Another installation under the same ID is another quark, whose items these aren't.
  if (quark?.installation !== gluon.quark.installation) return { state: "removed" };
  if (state?.type === "gone") return { state: "gone" };
  const standing = quarkStanding(quark);
  if (standing.kind === "off") return { state: "off" };
  if (standing.kind !== "up")
    return { state: standing.kind === "down" ? "down" : "waiting", text: standing.text };
  if (!state) return { state: "opening" };
  if (state.type === "failed" || state.type === "unwatched")
    return {
      state: state.type,
      message: state.problem.message,
      ...(state.problem.guidance ? { guidance: state.problem.guidance } : {}),
    };
  const { description } = state;
  return {
    state: "live",
    title: description.title,
    ...(description.status ? { status: description.status } : {}),
    needsYou: description.needsYou === true,
    ...(description.newer ? { newer: description.newer } : {}),
  };
}

const addressOf = ({ quark, kind, id }: GluonRef): GluonAddress => ({
  quark: { id: quark.id, installation: quark.installation },
  kind,
  id,
});
const nameOf = (quark: QuarkDescriptor): GluonQuark => ({
  quark: { id: quark.manifest.id, installation: quark.installation, title: quark.manifest.title },
  icon: quark.iconUrl ?? QUARKS_GLYPH_URL,
});

/** The owner's box, drawn in Matter's slot: the row that holds it gives the
 * way to its window. */
function Box({
  gluon,
  fill,
  framed = true,
}: {
  gluon: GluonRef;
  fill?: boolean;
  framed?: boolean;
}) {
  return <QuarkGluon gluon={gluon} fill={fill} framed={framed} />;
}

/**
 * Matter's page as every gluon list, picker and row draws through it, in
 * its own windows and quarks' alike: each gluon watched once through main,
 * where it stands read against its quark as it runs now, searches through
 * main's pacing, and the owner's box in Matter's slot.
 */
export function useGluonHost({
  bridge,
  gluons,
  quarks,
  place,
}: {
  bridge: Pick<DesktopBridge, "gluons">;
  gluons: PageGluons;
  quarks: readonly QuarkDescriptor[];
  place: Pick<SlotPlace, "open" | "turnOn">;
}): GluonHost {
  // The quarks as they run now, which every watch reads its gluon against:
  // set before any row's effect watches, so none shows its quark removed first.
  const now = useMemo(() => new QuarksNow(), []);
  useLayoutEffect(() => now.set(quarks), [now, quarks]);
  // The host stays the same while Matter's page runs, so no row watches again.
  const opens = useRef(place);
  opens.current = place;
  return useMemo(
    (): GluonHost => ({
      iconOf: (quark) =>
        now.quarks.find((each) => each.installation === quark.installation)?.iconUrl ??
        QUARKS_GLYPH_URL,
      onIcons: (listener) => now.subscribe(listener),
      watch(gluon, listener) {
        const address = addressOf(gluon);
        let told: string | undefined;
        const tell = () => {
          // The holder's reference names its owner's installation, on this
          // host's computer: another under the same ID is another quark.
          const quark = now.quarks.find((each) => each.installation === gluon.quark.installation);
          const showing = gluonShowing(gluon, quark, gluons.state(address));
          const said = JSON.stringify(showing);
          if (said === told) return;
          told = said;
          listener(showing);
        };
        const hide = gluons.show(address);
        const unheard = gluons.subscribe(tell);
        const unquarked = now.subscribe(tell);
        tell();
        return () => {
          hide();
          unheard();
          unquarked();
        };
      },
      search(query, signal, events) {
        const { on, off } = gluonSearchReach(now.quarks, () => true);
        events.asked(on.map(({ quark }) => nameOf(quark)));
        events.off(off.map(nameOf));
        for (const { quark, down } of on) {
          const named = nameOf(quark);
          if (down) {
            events.failed(named, { message: down });
            continue;
          }
          const ask = (again: boolean) => {
            bridge.gluons
              .search(
                quark.manifest.id,
                { ...(query ? { query } : {}), limit: PICKER_PAGE },
                signal,
              )
              .then(
                (reply) => {
                  if (signal.aborted) return;
                  if (reply.ok)
                    events.found({ ...named, gluons: reply.page.items, more: reply.page.more });
                  // Replaced by another caller's search, as the person's own
                  // newer one ends this one's signal: asked again once, so two
                  // callers asking again can't replace each other for good.
                  else if (reply.problem.code === GLUON_SEARCH_SUPERSEDED && !again) ask(true);
                  else events.failed(named, reply.problem);
                },
                (error: unknown) => {
                  if (!signal.aborted) events.failed(named, problemOf(error));
                },
              );
          };
          ask(false);
        }
      },
      Box,
      open(gluon) {
        const quark = now.quarks.find((each) => each.installation === gluon.quark.installation);
        opens.current.open(gluon.quark.id, gluonPlace(gluon, quark));
      },
      turnOn: (quark) => opens.current.turnOn(quark.id),
      retry: (gluon) => bridge.gluons.retry(addressOf(gluon)),
    }),
    [bridge, gluons, now],
  );
}

/** The quarks as they run now, outside React, for the watches made with them. */
class QuarksNow {
  quarks: readonly QuarkDescriptor[] = [];
  private listeners = new Set<() => void>();
  set(quarks: readonly QuarkDescriptor[]) {
    this.quarks = quarks;
    for (const listener of [...this.listeners]) listener();
  }
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
}
