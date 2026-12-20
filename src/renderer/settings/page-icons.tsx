import type { ReactNode } from "react";
import { NavIcon } from "../nav-icon.tsx";
import type { SettingsPage } from "./catalog.ts";

/** Each of Settings' own pages as its side list draws it, beside its name. */
export const PAGE_ICONS: Record<SettingsPage, ReactNode> = {
  you: <NavIcon name="you" />,
  general: <NavIcon name="settings" />,
  chat: <NavIcon name="conversation" />,
  schedules: <NavIcon name="clock" />,
  appearance: <NavIcon name="theme" />,
  integrations: <NavIcon name="link" />,
  agent: <NavIcon name="agent" />,
  dictation: <NavIcon name="dictate" />,
  connections: <NavIcon name="devices" />,
  allowed: <NavIcon name="allowed" />,
  quarks: <NavIcon name="quarks" />,
  about: <NavIcon name="note" />,
};
