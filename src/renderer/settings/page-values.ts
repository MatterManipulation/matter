import { useAtomValue } from "@effect/atom-react/Hooks";
import { scheduleGroup, useScheduleBook } from "@matter/ui/host";
import { ENGINE_CHOICES } from "../../agent/engines.ts";
import { checkWords } from "../../contract/update-words.ts";
import { resolveTheme } from "../../sdk/appearance.ts";
import { downLine } from "../../sdk/quark-standing.ts";
import { attentionOf, engineStanding } from "../AgentSettings.tsx";
import { firstNeed } from "../quark-page-helpers.ts";
import { useAgent } from "../shell/agent.ts";
import { savedAppearanceAtom, themeCatalogueAtom } from "../shell/appearance.ts";
import { recordsAtom } from "../shell/computers.ts";
import { useComputerId } from "../shell/connection.tsx";
import { quarkChangesAtom, updatesAtom } from "../shell/facts.ts";
import { matterAtom } from "../shell/matter-state.ts";
import { personAtom } from "../shell/person.ts";
import { connectionsAtom } from "../shell/registry.tsx";
import type { SettingsPage } from "./catalog.ts";

/** What a page's row says at its end: its value now, and what needs the person. */
export interface PageValue {
  readonly value?: string | undefined;
  readonly needs?: string | undefined;
}

const counted = (many: number, one: string, more: string) =>
  many === 0 ? undefined : many === 1 ? `1 ${one}` : `${many} ${more}`;

/** Each page's value for Settings' list in the hand, from the stores Matter's
 * page already follows, the schedules' among them, which listens while the
 * list is drawn: nothing where they don't know, never a guess. The count of
 * skills isn't among them: only their page reads their folders. */
export function usePageValues(): Partial<Record<SettingsPage, PageValue>> {
  const computer = useComputerId();
  const person = useAtomValue(personAtom(computer));
  const theme = useAtomValue(savedAppearanceAtom).theme;
  const catalogue = useAtomValue(themeCatalogueAtom);
  const here = useAtomValue(connectionsAtom).here;
  const records = useAtomValue(recordsAtom);
  const { view } = useAgent();
  const book = useScheduleBook();
  const quarks = useAtomValue(matterAtom(computer))?.quarks ?? [];
  const installed = useAtomValue(quarkChangesAtom(computer))?.installed;
  const updates = useAtomValue(updatesAtom(computer));

  const computers = new Set(records.map((record) => record.computer.id));
  if (here) computers.add(here.computer.id);
  const unpaired = records.find(
    ({ reach }) => reach?.kind === "unpaired" || reach?.kind === "another",
  );
  const ready = ENGINE_CHOICES.filter(
    (choice) => view && engineStanding(view, choice).kind === "ready",
  );
  const schedules = book.status === "ready" ? book.schedules : [];
  const quark = quarks.find((each) => each.enabled && (firstNeed(each) || downLine(each)));
  return {
    you: { value: person.name },
    appearance: { value: resolveTheme(catalogue, theme).theme.name },
    connections: {
      value: counted(computers.size, "computer", "computers"),
      needs: unpaired && `Pair ${unpaired.computer.name} again`,
    },
    agent: {
      value: ready.length > 0 ? `${ready.length} ready` : undefined,
      needs: ENGINE_CHOICES.map((choice) => attentionOf(view, choice)).find(Boolean),
    },
    schedules: {
      value: counted(schedules.filter(({ on }) => on).length, "on", "on"),
      needs: schedules.some((each) => scheduleGroup(each) === "Needs you")
        ? "A schedule stopped"
        : undefined,
    },
    quarks: {
      value: installed && installed.length > 0 ? String(installed.length) : undefined,
      needs: quark && (firstNeed(quark)?.need.label ?? downLine(quark)),
    },
    about: {
      value: updates?.ready
        ? "Update ready"
        : updates?.status.kind === "upToDate"
          ? checkWords(updates.status)
          : undefined,
    },
  };
}
