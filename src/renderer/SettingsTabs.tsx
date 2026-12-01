import { StatusDot } from "@matter/ui";
import { useTabStrip } from "./tab-strip.ts";

export interface SettingsTab {
  id: string;
  label: string;
  /** What a tab's page still needs set up, which it carries as a dot. */
  attention?: string | undefined;
}

/** A Settings page's tabs, Appearance's and each quark's. The open tab is part
 * of the Settings window's place, so the caller holds it. */
export function SettingsTabs({
  label,
  tabs,
  current,
  onTab,
}: {
  label: string;
  tabs: readonly SettingsTab[];
  current: string;
  onTab(tab: string): void;
}) {
  const strip = useTabStrip(
    tabs.findIndex((tab) => tab.id === current),
    tabs.length,
  );
  return (
    <div ref={strip} className="settings-tabs scrolling-tabs" role="tablist" aria-label={label}>
      {tabs.map((entry) => (
        <button
          key={entry.id}
          type="button"
          role="tab"
          className="settings-tab"
          aria-selected={entry.id === current}
          onClick={() => onTab(entry.id)}
        >
          {entry.label}
          {entry.attention && <StatusDot tone="warn" title={entry.attention} />}
        </button>
      ))}
    </div>
  );
}
