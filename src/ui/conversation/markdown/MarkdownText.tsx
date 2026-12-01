import {
  createContext,
  type JSX,
  memo,
  type ReactNode,
  type RefObject,
  useContext,
  useRef,
  useState,
} from "react";
import Markdown, { type Components, defaultUrlTransform, type ExtraProps } from "react-markdown";
import { ARRIVING_MS, ArrivalLog, markArrivals, type Span, spansIn } from "./arrivals.ts";
import { splitBlocks } from "./blocks.ts";
import { Callout } from "./Callout.tsx";
import { CodeFrame, HighlightedCode, WordsRecord, WordsStart } from "./CodeBlock.tsx";
import { Formula } from "./Formula.tsx";
import { type FilePlace, filePathOf, linkedFile } from "./file-paths.ts";
import { InLink, MarkdownImage } from "./MarkdownImage.tsx";
import { MermaidDiagram } from "./MermaidDiagram.tsx";
import { anchors, CALLOUTS, type Callout as CalloutKind, remarkReadme } from "./syntax.ts";
import { REMARK } from "./words.ts";

/** Links in what the agent wrote open in the person's browser, never in Matter. */
export const OpenExternal = createContext<(url: string) => void>(() => {});

/** Opens a file an answer names (`filePathOf`), with the line and column
 * it names: where the quark drawing the conversation says (`onOpenFile`),
 * else in the person's own app for it, where the conversation's folder can
 * be read; without it, a path is only words. */
export const OpenPath = createContext<((file: FilePlace) => void) | undefined>(undefined);

/** The answer a link is in: a link to `#a-heading` jumps within it. */
const Answer = createContext<RefObject<HTMLDivElement | null> | null>(null);

type Node = NonNullable<ExtraProps["node"]>;

/** The text inside a drawn node, as Markdown wrote it. */
function textOf(node: Node | Node["children"][number] | undefined): string {
  if (node?.type === "text") return node.value;
  return node && "children" in node ? node.children.map(textOf).join("") : "";
}

/** Brings the person to `#fragment` within the answer: the element of that ID
 * (a footnote), or the heading whose anchor it is. */
function jump(answer: HTMLElement, fragment: string): void {
  let wanted: string;
  try {
    wanted = decodeURIComponent(fragment);
  } catch {
    wanted = fragment;
  }
  const headings = [...answer.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")];
  const at = anchors(headings.map((heading) => heading.textContent ?? "")).indexOf(
    wanted.toLowerCase(),
  );
  const target = answer.querySelector<HTMLElement>(`[id="${CSS.escape(wanted)}"]`) ?? headings[at];
  target?.scrollIntoView({ block: "start" });
  target?.focus({ preventScroll: true });
}

function Link({ href, children }: { href: string | undefined; children: ReactNode }) {
  const open = useContext(OpenExternal);
  const openPath = useContext(OpenPath);
  const answer = useContext(Answer);
  // A link to a file the answer names opens it, as its path in code does;
  // where the conversation opens no files, it is only words.
  const file = href && !href.startsWith("#") ? linkedFile(href) : undefined;
  if (file && !openPath) return children;
  return (
    <a
      href={href}
      onClick={(event) => {
        event.preventDefault();
        if (href?.startsWith("#")) {
          if (answer?.current) jump(answer.current, href.slice(1));
        } else if (file) openPath?.(file);
        else if (href) open(href);
      }}
    >
      <InLink.Provider value={true}>{children}</InLink.Provider>
    </a>
  );
}

/** A file's path in code, which opens the file where the conversation offers
 * that; inside a link, the link opens what it names. */
function FilePath({ file, children }: { file: FilePlace; children: ReactNode }) {
  const openPath = useContext(OpenPath);
  const inLink = useContext(InLink);
  if (!openPath || inLink) return <code>{children}</code>;
  return (
    <button
      type="button"
      className="conversation-path"
      title={`Open ${file.path}`}
      onClick={() => openPath(file)}
    >
      <code>{children}</code>
    </button>
  );
}

/** A heading a link in its answer can jump to, and focus. */
function heading(Tag: "h1" | "h2" | "h3" | "h4" | "h5" | "h6") {
  return ({ node: _node, ...props }: JSX.IntrinsicElements[typeof Tag] & ExtraProps) => (
    <Tag dir="auto" tabIndex={-1} {...props} />
  );
}

/** Words that just arrived, fading in from when they came. Drawn anew, as
 * when their block takes another shape, they take the fade up where it was:
 * nothing already shown fades in again. */
function Arriving({ at, children }: { at: number; children: ReactNode }) {
  const [delay] = useState(() => Math.min(0, at - performance.now()));
  return (
    <span
      className="conversation-arriving"
      style={{ animationDuration: `${ARRIVING_MS}ms`, animationDelay: `${delay}ms` }}
    >
      {children}
    </span>
  );
}

const isCallout = (kind: unknown): kind is CalloutKind =>
  (CALLOUTS as readonly unknown[]).includes(kind);

/** One object for every render: react-markdown re-renders all it shows when
 * its components change. */
const COMPONENTS: Components = {
  pre({ node }) {
    const code = node?.children[0];
    if (code?.type !== "element") return null;
    const classes = code.properties.className;
    const language = (Array.isArray(classes) ? classes : [])
      .map((name) => /^language-(.+)$/.exec(String(name))?.[1])
      .find((name) => name !== undefined);
    // A line of the block ends as Markdown says a line ends, however the
    // words were written: its code is shown, copied and run with plain line
    // breaks. Markdown ends the block with a line break of its own.
    const source = textOf(code).replace(/\r\n?/g, "\n").replace(/\n$/, "");
    // Whether its closing fence has come (syntax.ts): what is still being written draws as code.
    const complete = code.properties.dataComplete === true;
    if (language === "math" && complete) return <Formula tex={source} display />;
    if (language === "mermaid" && complete) return <MermaidDiagram source={source} />;
    return (
      <CodeFrame
        language={language}
        code={source}
        runnable={complete}
        {...(node?.position?.start.offset === undefined
          ? {}
          : { block: node.position.start.offset })}
      >
        <HighlightedCode
          language={language === "math" ? undefined : language}
          code={source}
          complete={complete}
        />
      </CodeFrame>
    );
  },
  code({ node, className, children }) {
    const classes = String(className ?? "").split(" ");
    if (classes.includes("math-inline") || classes.includes("math-display"))
      return <Formula tex={textOf(node)} display={classes.includes("math-display")} />;
    const file = className ? undefined : filePathOf(textOf(node));
    if (file) return <FilePath file={file}>{children}</FilePath>;
    return <code className={className}>{children}</code>;
  },
  a({ href, children }) {
    return <Link href={href}>{children}</Link>;
  },
  img({ src, alt }) {
    return <MarkdownImage src={typeof src === "string" ? src : ""} alt={alt ?? ""} />;
  },
  blockquote({ node, children }) {
    const kind = node?.properties.dataCallout;
    if (isCallout(kind)) return <Callout kind={kind}>{children}</Callout>;
    return <blockquote>{children}</blockquote>;
  },
  // Each paragraph runs in its own text's direction, right to left included.
  p({ node: _node, ...props }) {
    return <p dir="auto" {...props} />;
  },
  li({ node: _node, ...props }) {
    return <li dir="auto" {...props} />;
  },
  h1: heading("h1"),
  h2: heading("h2"),
  h3: heading("h3"),
  h4: heading("h4"),
  h5: heading("h5"),
  h6: heading("h6"),
  // Marked by markArrivals: a new arrival is a new span, so its fade starts afresh.
  span({ node, ...props }) {
    const at = node?.properties.dataArrived;
    if (typeof at === "number")
      return (
        <Arriving key={at} at={at}>
          {props.children}
        </Arriving>
      );
    return <span {...props} />;
  },
  table({ children }) {
    return (
      <div className="conversation-table">
        <table>{children}</table>
      </div>
    );
  },
};

/** An image's address goes to `MarkdownImage` as written, which decides how
 * it may load, and a link's to a file (`linkedFile`), `file:` or a drive's
 * included, to `Link`, which opens only that file; every other address is
 * cleaned as Markdown cleans it, which clears any it doesn't know. */
const addresses = (url: string, key: string, node: Readonly<Node>) =>
  (key === "src" && node.tagName === "img") ||
  (key === "href" && node.tagName === "a" && linkedFile(url) !== undefined)
    ? url
    : defaultUrlTransform(url);

/** A node of what Markdown draws, as `imagesAsWords` reads it. */
interface DrawnNode {
  type: string;
  tagName?: string;
  properties?: { alt?: unknown };
  children?: DrawnNode[];
}

/** Each image as its words, for Markdown read rather than seen. */
function imagesAsWords() {
  const rewrite = (node: DrawnNode) => {
    node.children = node.children?.map((child) => {
      if (child.tagName === "img")
        return { type: "text", value: String(child.properties?.alt ?? "") };
      rewrite(child);
      return child;
    });
  };
  return (tree: object) => rewrite(tree as DrawnNode);
}
const WORDS = [imagesAsWords];

/** Markdown read as words, as a live region announces it: its marks go, an
 * image is its words, and nothing in it can take the focus. Read again only
 * when its text changes: a turn's announcement is a whole answer, and the
 * conversation draws on under it with every streamed word. */
export const MarkdownWords = memo(function MarkdownWords({ text }: { text: string }) {
  return (
    <Markdown remarkPlugins={REMARK} rehypePlugins={WORDS} allowedElements={["p"]} unwrapDisallowed>
      {text}
    </Markdown>
  );
});

const UNMARKED: [] = [];

/** A block parsed and drawn again only when its text changes: in a stream,
 * the last block alone. The words of its `spans` fade in. A block whose text
 * stays keeps what it drew, so its last words finish fading in. */
const MarkdownBlock = memo(
  function MarkdownBlock({
    text,
    spans,
    readme,
  }: {
    text: string;
    spans: readonly Span[];
    readme?: string;
  }) {
    return (
      <Markdown
        remarkPlugins={readme === undefined ? REMARK : [...REMARK, remarkReadme(readme)]}
        rehypePlugins={
          spans.length
            ? [() => (tree: Parameters<typeof markArrivals>[0]) => markArrivals(tree, text, spans)]
            : UNMARKED
        }
        components={COMPONENTS}
        urlTransform={addresses}
        skipHtml={readme !== undefined}
      >
        {text}
      </Markdown>
    );
  },
  (before, after) => before.text === after.text && before.readme === after.readme,
);

/** Markdown drawn block by block (blocks.ts): as an answer streams, its
 * finished blocks stay as drawn, and only the one being written is parsed again. */
export const MarkdownText = memo(function MarkdownText({
  text,
  record,
  streaming = false,
  readme,
}: {
  text: string;
  /** The conversation's record these words are, under which what the person
   * sets on their code blocks is kept; undefined for words that are no
   * record's, where it lasts only while they are drawn. */
  record: string | undefined;
  /** Its words are still arriving: each new one fades in. */
  streaming?: boolean;
  /** Quark title for a Marketplace README: drops HTML, relative pictures and a matching h1. */
  readme?: string;
}) {
  const answer = useRef<HTMLDivElement>(null);
  // Kept as it draws, so drawing the same text again records nothing new.
  const log = useRef<ArrivalLog>(undefined);
  log.current ??= new ArrivalLog(text, streaming);
  const arrivals = log.current.seen(text, streaming, performance.now());
  return (
    <Answer.Provider value={answer}>
      <div ref={answer} className="matter-conversation conversation-md">
        <WordsRecord.Provider value={record}>
          {splitBlocks(text).map((block) => (
            <WordsStart.Provider key={block.at} value={block.at}>
              <MarkdownBlock text={block.text} spans={spansIn(arrivals, block)} readme={readme} />
            </WordsStart.Provider>
          ))}
        </WordsRecord.Provider>
      </div>
    </Answer.Provider>
  );
});
