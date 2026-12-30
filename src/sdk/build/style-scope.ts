/**
 * A quark's CSS applies to its own UI only: the build wraps its bundle in
 * `@scope`, to the mark Matter sets on every element that UI draws in
 * (`../quark-scope.ts`), where a selector matches only below the mark. The
 * quark's author writes plain CSS; what no scope holds is refused, each at its
 * file and line: an at-rule that acts on the whole window, a @keyframes name
 * Matter or another quark could also use, and a selector of :root, html or
 * body, or of [data-hand] with no :scope, which would match nothing there.
 */
import { scopeSelector } from "../quark-scope.ts";

/** At-rules that only narrow when the rules inside apply, and so stay in the scope. */
const GROUPS = new Set(["media", "supports", "container", "layer", "scope", "starting-style"]);
/** Statements the bundle takes in or keeps: an import of more of the quark's
 * CSS (one from elsewhere is refused from the bundle's own imports), a layer order. */
const STATEMENTS = new Set(["import", "layer", "charset"]);
const ALLOWED =
  "@media, @supports, @container, @layer, @scope, @starting-style and its own @keyframes";

interface Token {
  kind: "at" | "ident" | "function" | "space" | "other";
  text: string;
  at: number;
}

const NAME = /[\w-]|\P{ASCII}/u;
const IDENT_START = /[A-Za-z_\\]|\P{ASCII}/u;

/** CSS's tokens, as far as scoping reads them: names, at-rules, functions,
 * strings and punctuation, with comments as space. */
function* tokenize(css: string): Generator<Token> {
  let i = 0;
  const name = () => {
    while (i < css.length && (NAME.test(css[i] ?? "") || css[i] === "\\"))
      i += css[i] === "\\" ? 2 : 1;
  };
  while (i < css.length) {
    const at = i;
    const char = css[i] ?? "";
    const next = css[i + 1] ?? "";
    if (char === "/" && next === "*") {
      const end = css.indexOf("*/", i + 2);
      i = end < 0 ? css.length : end + 2;
      yield { kind: "space", text: " ", at };
    } else if (/\s/.test(char)) {
      while (/\s/.test(css[i] ?? "")) i++;
      yield { kind: "space", text: " ", at };
    } else if (char === '"' || char === "'") {
      i++;
      while (i < css.length && css[i] !== char && css[i] !== "\n") i += css[i] === "\\" ? 2 : 1;
      i++;
      yield { kind: "other", text: css.slice(at, i), at };
    } else if (char === "@" || char === "#") {
      i++;
      name();
      yield { kind: char === "@" ? "at" : "other", text: css.slice(at, i), at };
    } else if (
      IDENT_START.test(char) ||
      (char === "-" && (next === "-" || IDENT_START.test(next)))
    ) {
      name();
      const text = css.slice(at, i);
      if (css[i] !== "(") yield { kind: "ident", text, at };
      else if (text.toLowerCase() === "url" && !/^\(\s*["']/.test(css.slice(i, i + 64))) {
        // An unquoted URL is one token, whatever it holds.
        const end = css.indexOf(")", i);
        i = end < 0 ? css.length : end + 1;
        yield { kind: "other", text: css.slice(at, i), at };
      } else {
        i++;
        yield { kind: "function", text, at };
      }
    } else {
      i++;
      yield { kind: "other", text: char, at };
    }
  }
}

/** What a block holds: rules, a style rule's declarations and nested rules,
 * or what scoping doesn't read (a refused at-rule's body, keyframes, a custom
 * property's value). */
type Block = "rules" | "style" | "skip" | "value";

/** The selector's names of Matter's own elements, :root, html and body. */
function rootSelectors(selector: Token[]): Token[] {
  let attribute = 0;
  return selector.filter((token, index) => {
    if (token.text === "[") attribute++;
    else if (token.text === "]") attribute--;
    if (attribute > 0 || token.kind !== "ident") return false;
    const before = selector[index - 1]?.text;
    const name = token.text.toLowerCase();
    if (name === "root") return before === ":";
    return (
      (name === "html" || name === "body") && before !== "." && before !== ":" && before !== "|"
    );
  });
}

/** The selector's classes of Matter's own (`.matter-…`), which change with Matter. */
function matterClasses(selector: Token[]): Token[] {
  let attribute = 0;
  return selector.filter((token, index) => {
    if (token.text === "[") attribute++;
    else if (token.text === "]") attribute--;
    return (
      attribute === 0 &&
      token.kind === "ident" &&
      selector[index - 1]?.text === "." &&
      token.text.toLowerCase().startsWith("matter-")
    );
  });
}

/** Each `[data-hand]` in the selector that means Matter's page, which its scope
 * keeps it from reaching: with `:scope` or `&` after it, it does. */
function strayHands(selector: Token[]): Token[] {
  let depth = 0;
  const each: Token[][] = [[]];
  for (const token of selector) {
    if (token.kind === "function" || token.text === "(") depth++;
    else if (token.text === ")") depth--;
    if (token.text === "," && depth === 0) each.push([]);
    else each.at(-1)?.push(token);
  }
  return each.flatMap((one) => {
    const reaches = one.some(
      ({ text }, at) => text === "&" || (text === "scope" && one[at - 1]?.text === ":"),
    );
    if (reaches) return [];
    return one.filter(({ text }, at) => {
      const before = one[at - 2];
      const alone = !before || before.kind === "space" || before.kind === "function";
      const bare = one[at - 1]?.text === "[" && one[at + 1]?.text === "]";
      return text === "data-hand" && bare && alone;
    });
  });
}

/** Everything in one CSS file that the quark's scope can't hold, as `file:line: problem`. */
export function scopeProblems(css: string, file: string, quark: string): string[] {
  const problems: string[] = [];
  const where = (token: Token) => `${file}:${css.slice(0, token.at).split("\n").length}`;
  const atRule = (head: Token) => {
    problems.push(
      `${where(head)}: ${head.text} acts on everything in Matter's window, not only the quark's UI; a quark's CSS can use ${ALLOWED}`,
    );
  };
  const matterClass = (own: Token) => {
    problems.push(
      `${where(own)}: .${own.text} is Matter's own class, which changes with Matter: style your own class, which a @matter/ui part takes as className`,
    );
  };
  const stack: { block: Block; prelude: Token[] }[] = [{ block: "rules", prelude: [] }];
  for (const token of tokenize(css)) {
    const current = stack.at(-1);
    if (!current) break;
    if (current.block === "skip" || current.block === "value") {
      if (token.text === "{") stack.push({ block: "skip", prelude: [] });
      else if (token.text === "}") stack.pop();
      continue;
    }
    const [head, ...rest] = current.prelude;
    if (token.text === "{") {
      let block: Block = "style";
      if (head?.kind === "at") {
        const name = head.text.slice(1).toLowerCase();
        // An @scope's root and limit select as any selector does.
        if (name === "scope") for (const own of matterClasses(rest)) matterClass(own);
        if (GROUPS.has(name)) block = current.block;
        else if (name === "keyframes") {
          block = "skip";
          const named = rest.find((part) => part.kind !== "space");
          const keyframes = named?.text.replace(/^(["'])(.*)\1$/, "$2") ?? "";
          if (keyframes !== quark && !keyframes.startsWith(`${quark}-`))
            problems.push(
              `${where(head)}: @keyframes ${keyframes} names an animation everything in Matter's window shares; name it ${quark}-${keyframes}, starting with the quark's ID`,
            );
        } else {
          block = "skip";
          atRule(head);
        }
      } else if (current.block === "style" && head?.text.startsWith("--")) {
        // A custom property's value may hold braces; its declaration goes on.
        stack.push({ block: "value", prelude: [] });
        continue;
      } else {
        for (const root of rootSelectors(current.prelude))
          problems.push(
            `${where(root)}: ${root.text.toLowerCase() === "root" ? ":root" : root.text} is Matter's, outside the quark's UI, where its CSS applies; select the quark's own elements, such as its view's outermost one`,
          );
        for (const own of matterClasses(current.prelude)) matterClass(own);
        for (const hand of strayHands(current.prelude))
          problems.push(
            `${where(hand)}: [data-hand] is on Matter's page, outside the quark's UI, so this matches nothing: write [data-hand] :scope before the quark's own selector`,
          );
      }
      current.prelude = [];
      stack.push({ block, prelude: [] });
    } else if (token.text === "}") {
      // A declaration left without `;` ends with its block.
      if (stack.length > 1) stack.pop();
    } else if (token.text === ";") {
      if (head?.kind === "at" && !STATEMENTS.has(head.text.slice(1).toLowerCase())) atRule(head);
      current.prelude = [];
    } else if (token.kind !== "space" || current.prelude.length) current.prelude.push(token);
  }
  return problems;
}

/** The bundle's CSS inside the quark's scope, one line further down. A source
 * map's link stays last, outside it. */
export function scopeStyles(css: string, quark: string): string {
  const link = css.lastIndexOf("/*# sourceMappingURL=");
  const [rules, after] = link < 0 ? [css, ""] : [css.slice(0, link), css.slice(link)];
  return `@scope (${scopeSelector(quark)}) {\n${rules}}\n${after}`;
}
