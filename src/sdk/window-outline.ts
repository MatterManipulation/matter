/** What an outline of a window holds at most: a screen's worth of parts. */
const OUTLINE_CHARS = 20_000;
const NAME_CHARS = 120;

const ROLES = new Set([
  "button",
  "checkbox",
  "combobox",
  "heading",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "searchbox",
  "slider",
  "switch",
  "tab",
  "textbox",
]);
const INPUT_ROLES: Record<string, string> = {
  button: "button",
  checkbox: "checkbox",
  radio: "radio",
  range: "slider",
  reset: "button",
  search: "searchbox",
  submit: "button",
};
const clip = (text: string, length = NAME_CHARS) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > length ? `${line.slice(0, length)}…` : line;
};

function roleOf(element: Element): string | undefined {
  const given = element.getAttribute("role");
  if (given) return ROLES.has(given) ? given : undefined;
  const tag = element.tagName.toLowerCase();
  if (tag === "input") {
    const { type } = element as HTMLInputElement;
    return type === "hidden" ? undefined : (INPUT_ROLES[type] ?? "textbox");
  }
  if (tag === "button" || tag === "summary") return "button";
  if (tag === "a") return element.hasAttribute("href") ? "link" : undefined;
  if (tag === "select") return "combobox";
  if (tag === "textarea") return "textbox";
  if (/^h[1-6]$/.test(tag)) return "heading";
  return element.getAttribute("contenteditable") === "true" ? "textbox" : undefined;
}

function nameOf(element: Element): string {
  const label = element.getAttribute("aria-label");
  if (label) return clip(label);
  const by = element.getAttribute("aria-labelledby");
  if (by) {
    const named = by
      .split(/\s+/)
      .map((id) => element.ownerDocument.getElementById(id)?.textContent ?? "")
      .join(" ");
    if (named.trim()) return clip(named);
  }
  const labels = (element as HTMLInputElement).labels;
  if (labels?.length) return clip([...labels].map((each) => each.textContent ?? "").join(" "));
  const tag = element.tagName.toLowerCase();
  const typedIn = tag === "input" || tag === "textarea" || tag === "select";
  return clip(
    (typedIn ? "" : element.textContent) ||
      element.getAttribute("placeholder") ||
      element.getAttribute("title") ||
      "",
  );
}

/** Marks a person reads from the part, beyond its name; a password's value never shows. */
function statesOf(element: Element, role: string): string[] {
  const states: string[] = [];
  const field = element as HTMLInputElement;
  if (field.disabled || element.getAttribute("aria-disabled") === "true") states.push("disabled");
  if (field.checked || element.getAttribute("aria-checked") === "true") states.push("checked");
  if (
    (role === "textbox" || role === "searchbox" || role === "combobox") &&
    field.type !== "password" &&
    field.value
  )
    states.push(`value ${JSON.stringify(clip(field.value))}`);
  return states;
}

const outOfSight = (element: Element) =>
  element.closest("[hidden], [aria-hidden='true'], [inert]") !== null ||
  // Absent where nothing lays a page out, as in tests.
  element.checkVisibility?.() === false;

/** Every element under `root`, each once, in the order a reader meets them:
 * what an element owns (`aria-owns`), which Matter draws elsewhere in the
 * document as it does a window's dialogs and a web page, comes after the
 * element's own children, unless the owner is out of sight. An element met
 * already, named twice or by two owners or its own owner's child, isn't
 * listed again. */
function within(root: Element, met = new Set<Element>([root])): Element[] {
  const ids = root.getAttribute("aria-owns");
  const owned =
    ids && !outOfSight(root)
      ? ids.split(/\s+/).flatMap((id) => root.ownerDocument.getElementById(id) ?? [])
      : [];
  return [...root.children, ...owned].flatMap((each) => {
    if (met.has(each)) return [];
    met.add(each);
    return [each, ...within(each, met)];
  });
}

/** A window's parts a person acts on or finds their way by, in order. */
function windowParts(root: Element): { role: string; name: string; states: string[] }[] {
  return within(root).flatMap((element) => {
    const role = roleOf(element);
    return !role || outOfSight(element)
      ? []
      : [{ role, name: nameOf(element), states: statesOf(element, role) }];
  });
}

/**
 * A window's parts as text, one line each: a button, a field and what it holds,
 * a heading. The way an agent checks what a window offers; it presses nothing.
 */
export function windowOutline(root: Element): string {
  const lines: string[] = [];
  let size = 0;
  let more = 0;
  for (const { role, name, states } of windowParts(root)) {
    const line = [role, JSON.stringify(name), ...states].join(" ");
    if (size + line.length > OUTLINE_CHARS) {
      more += 1;
      continue;
    }
    lines.push(line);
    size += line.length + 1;
  }
  if (more) lines.push(`(${more} more left out)`);
  return lines.join("\n");
}
