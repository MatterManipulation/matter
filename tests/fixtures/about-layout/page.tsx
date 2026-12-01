import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { AboutCommands, AboutLicences } from "../../../src/contract/about.ts";
import type { AboutBridge } from "../../../src/renderer/bridges.ts";
import { AboutSettings } from "../../../src/renderer/settings/AboutSettings.tsx";
import { PageOwnerContext, SettingsPane } from "../../../src/renderer/settings/Setting.tsx";
import type { UpdatesView } from "../../../src/sdk/updates.ts";
import "../../../src/renderer/index.css";

type Scenario = "default" | "failed" | "licences";

const COMMANDS_BY_SCENARIO: Record<Scenario, AboutCommands> = {
  default: {
    binDir: "/home/user/.matter/bin",
    platform: "linux",
    commands: [
      { name: "matter", status: "onPath", path: "/home/user/.matter/bin/matter" },
      { name: "matter-quark", status: "onPath", path: "/home/user/.matter/bin/matter-quark" },
    ],
  },
  failed: {
    binDir: "/home/user/.matter/bin",
    platform: "linux",
    commands: [
      {
        name: "matter",
        status: "notOnPath",
        launcher: "/home/user/.matter/bin/matter",
      },
      {
        name: "matter-quark",
        status: "shadowed",
        path: "/usr/local/bin/matter-quark",
        launcher: "/home/user/.matter/bin/matter-quark",
      },
    ],
  },
  licences: {
    binDir: "/home/user/.matter/bin",
    platform: "linux",
    commands: [
      { name: "matter", status: "onPath", path: "/home/user/.matter/bin/matter" },
      { name: "matter-quark", status: "onPath", path: "/home/user/.matter/bin/matter-quark" },
    ],
  },
};

const UPDATES_BY_SCENARIO: Record<Scenario, UpdatesView> = {
  default: { version: "2026.11.30.1", status: { kind: "upToDate" } },
  failed: {
    version: "2026.11.30.1",
    status: { kind: "failed", message: "Couldn't reach the update site" },
  },
  licences: { version: "2026.11.30.1", status: { kind: "upToDate" } },
};

const SAMPLE_LICENCES: AboutLicences = {
  matterLicence: "MIT License\n\nPermission is hereby granted, free of charge.",
  packages: [
    {
      id: "@scope/very-long-package-name-for-layout-checks@14.2.1",
      name: "@scope/very-long-package-name-for-layout-checks",
      version: "14.2.1",
      licence: "Apache-2.0",
      source: "https://github.com/example/very-long-package-name",
    },
    {
      id: "effect@4.0.0",
      name: "effect",
      version: "4.0.0",
      licence: "MIT",
    },
  ],
};

function Page() {
  const [scenario, setScenario] = useState<Scenario>("default");
  const about: AboutBridge = {
    commands: async () => COMMANDS_BY_SCENARIO[scenario],
    licences: async () => SAMPLE_LICENCES,
    licenceText: async (id) =>
      `MIT License\n\nNotice text for ${id}\nhttps://example.invalid/very/long/url/without/spaces/to/test/wrapping/behavior/at/320px`,
  };

  (window as unknown as { setScenario: (next: Scenario) => void }).setScenario = setScenario;

  return (
    <div className="settings-shell" data-compact="true" style={{ height: "100%" }}>
      <PageOwnerContext.Provider value="mixed">
        <SettingsPane heading="About">
          <AboutSettings
            key={scenario}
            updates={UPDATES_BY_SCENARIO[scenario]}
            applying={false}
            onApply={() => {}}
            onDownload={() => {}}
            onCheck={async () => {}}
            about={about}
            inApp={false}
            openExternal={() => {}}
            onAsk={() => {}}
            {...(scenario === "licences"
              ? {
                  initialLicences: {
                    query: "long",
                    pkg: "@scope/very-long-package-name-for-layout-checks@14.2.1",
                  },
                }
              : {})}
          />
        </SettingsPane>
      </PageOwnerContext.Provider>
    </div>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("No root");
createRoot(root).render(<Page />);
