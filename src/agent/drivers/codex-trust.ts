import { realpath } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * Codex reads a `.codex/` layer (its MCP servers, hooks, plugins and rules)
 * from the working folder and every folder above it up to its project's
 * root, and loads each only where it trusts that layer's own folder: by the
 * first saved decision it finds for that folder, then the project's root,
 * then the main repository's root, the canonical spelling of each before the
 * literal one (`config/src/loader/mod.rs`, `discover_project_layers` and
 * `decision_for_dir`, rust-v0.167.0 and rust-v0.169.0). It has no setting
 * that turns the search off (`ignore_project_config` is its loader's own), so
 * an `untrusted` decision for every folder a layer could come from comes
 * first for each, whatever the person trusted, and a decision there also
 * keeps Codex from writing a trust of its own into the person's configuration.
 *
 * Given at the app server's start (`-c`), it holds for every configuration
 * Codex reads in that process. The value is TOML, in which a JSON string is a
 * basic string once DEL, which TOML takes only escaped, is escaped too, so a
 * path stays data.
 */
export function untrustedProjectArgs(folders: readonly string[]): string[] {
  const quoted = (path: string) => JSON.stringify(path).replaceAll("\u007f", "\\u007f");
  const entries = [...new Set(folders)].map((path) => `${quoted(path)}={trust_level="untrusted"}`);
  return ["-c", `projects={${entries.join(",")}}`];
}

/** Every folder Codex may read a layer from, working in `folder`, as it may
 * spell it: the folder and each folder above it, as given and as its real
 * path, and the same from the folder's real path. Fails where the folder
 * isn't there. */
export async function layerFolders(folder: string): Promise<string[]> {
  const found = new Set<string>();
  for (const start of [folder, await realpath(folder)])
    for (let at = start; ; at = dirname(at)) {
      found.add(at);
      found.add(await realpath(at));
      if (dirname(at) === at) break;
    }
  return [...found];
}
