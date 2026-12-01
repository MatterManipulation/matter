import { act, type ReactNode } from "react";
import type { Roster } from "../src/renderer/bridges.ts";
import { ConnectionsPage } from "../src/renderer/settings/connections/ConnectionsPage.tsx";
import type { DesktopBridge } from "../src/sdk/desktop.ts";

/** Settings → Connections as Matter's window draws it at its own computer
 * (`bridge`), or as a device draws it for computer `at` (its bridge's
 * devices, none while it is away, `away` in their place) with its own
 * roster. Nothing is opened or asked of the agent unless `setUp` says. */
export const connectionsPage = (
  bridge: DesktopBridge,
  {
    roster = { kind: "link", ...bridge.computers },
    at = bridge.computer.id,
    devices = bridge.devices,
    away = null,
    openExternal = () => {},
    onAsk = () => {},
  }: {
    roster?: Roster;
    at?: string | null;
    devices?: DesktopBridge["devices"] | undefined;
    away?: ReactNode;
    openExternal?: (url: string) => void;
    onAsk?: (draft: string) => void;
  } = {},
) => (
  <ConnectionsPage
    roster={roster}
    at={{ computer: at, devices, away }}
    openExternal={openExternal}
    onAsk={onAsk}
  />
);

/** A computer's card on the page, by its name (its group's). */
export const cardOf = (name: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="group"][aria-label]')].find(
    (each) => each.getAttribute("aria-label") === name,
  );

/** The computers' cards, by their names, in the page's order. */
export const cardNames = (): (string | null)[] =>
  [...document.querySelectorAll('[role="group"][aria-label]')].map((each) =>
    each.getAttribute("aria-label"),
  );

/** What a card says of its computer under its name, as its row describes
 * itself to assistive tech; undefined where it says nothing. */
export const lineOf = (name: string): string | undefined => {
  const row = cardOf(name)?.querySelector("fieldset");
  const first = row?.getAttribute("aria-describedby")?.split(" ")[0];
  // Looked up in its row: two roots on a page can give the same IDs.
  return first ? (row?.querySelector(`[id="${first}"]`)?.textContent ?? undefined) : undefined;
};

/** Whether a card says its computer can open this one, as its row describes
 * itself to assistive tech: a line of its own. */
export const saysItOpens = (name: string): boolean => {
  const row = cardOf(name)?.querySelector("fieldset");
  return (row?.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .some(
      (id) => id && row?.querySelector(`[id="${id}"]`)?.textContent === "Can open this computer",
    );
};

/** The buttons a card offers now, by their names: those that can be pressed. */
export const offered = (name: string): (string | null)[] =>
  [...(cardOf(name)?.querySelectorAll("button") ?? [])]
    .filter((each) => !each.disabled)
    .map((each) => each.getAttribute("aria-label") ?? each.textContent);

/** Opens a card's "…" menu, and answers what it holds, group by group. */
export const moreOf = async (name: string, at = 0): Promise<(string | null)[][]> => {
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>(`[aria-label="More for ${name}"]`)][at]?.click(),
  );
  return [...document.querySelectorAll('[role="menu"] [role="group"]')].map((group) =>
    [...group.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent),
  );
};

/** Chooses `label` in the open menu. */
export const choose = async (label: string): Promise<void> => {
  await act(async () => {
    const item = [
      ...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]'),
    ].find((each) => each.textContent === label);
    if (!item) throw new Error(`No ${label} in the menu`);
    item.click();
  });
};

/** A card's Connect or Disconnect, by its computer's name. */
export const connectOf = (name: string): HTMLButtonElement | undefined =>
  [...(cardOf(name)?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((each) =>
    [`Connect ${name}`, `Disconnect ${name}`].includes(each.getAttribute("aria-label") ?? ""),
  );

/** Whether this device opens the card's computer, its button reading
 * Disconnect; undefined where it has neither. */
export const isConnected = (name: string): boolean | undefined => {
  const found = connectOf(name);
  return found ? found.getAttribute("aria-label")?.startsWith("Disconnect") : undefined;
};

/** Presses a card's Connect or Disconnect. */
export const pressConnect = (name: string): Promise<void> =>
  act(async () => {
    const found = connectOf(name);
    if (!found) throw new Error(`No Connect for ${name}`);
    found.click();
  });

/** Closes the open menu, as Escape does. */
const closeMenu = (): Promise<void> =>
  act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });

/** What a card's menu offers of this computer's access, its reason after
 * it where it is unavailable ("Allow accessTurn on Remote
 * access first."), then closes it; none where it offers neither. */
export const accessIn = async (name: string): Promise<string | undefined> => {
  const groups = await moreOf(name);
  await closeMenu();
  return (
    groups
      .flat()
      .find((label) => label?.startsWith("Revoke access") || label?.startsWith("Allow access")) ??
    undefined
  );
};

/** Chooses `label` in a card's "…" menu. */
export const fromMenu = async (name: string, label: string, at = 0): Promise<void> => {
  await moreOf(name, at);
  await choose(label);
};

/** A card's menu's words for each way of this computer's access. */
export const REVOKE = "Revoke access";
export const ALLOW = "Allow access";
