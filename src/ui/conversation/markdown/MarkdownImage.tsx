import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useEffectEvent,
  useState,
} from "react";
import { AnswerOwner, ConversationHostContext } from "../host.ts";
import { Working } from "../marks.tsx";
import { imageSource } from "./image-source.ts";
import { LargeView } from "./LargeView.tsx";

/** Inside a link, an image is the link's face: a click follows the link. */
export const InLink = createContext(false);

/** A document can supply its own local images, keyed by file revision. */
export const DocumentImage = createContext<
  ((src: string) => { key: string; read(): Promise<string | undefined> } | undefined) | undefined
>(undefined);

/** An image that doesn't show, as its words and address. */
function Words({ alt, src }: { alt: string; src: string }) {
  return (
    <span className="conversation-image-words">
      {alt && alt !== src && <span>{alt}</span>}
      <span className="conversation-image-address">{src}</span>
    </span>
  );
}

/** A picture the conversation's host reads (`read`), as an address in the
 * page: undefined while it reads, null when it can't be shown, as when there
 * is no `read`. `key` names the picture: it is read again only when that
 * changes, never when the host or `read` is made again. */
export function useHostImage(
  key: string,
  read: (() => Promise<Blob | string | undefined>) | undefined,
): string | null | undefined {
  // The reader as it is now: a host drawn again doesn't read the picture again.
  const reader = useEffectEvent(() => read);
  const loads = read !== undefined;
  const [shown, setShown] = useState<{ key: string; url: string | null }>();
  useEffect(() => {
    const load = reader();
    if (!loads || !load) return;
    let current = true;
    let url: string | undefined;
    load().then(
      (blob) => {
        if (!current) return;
        if (typeof blob === "string") {
          setShown({ key, url: blob });
          return;
        }
        url = blob ? URL.createObjectURL(blob) : undefined;
        setShown({ key, url: url ?? null });
      },
      () => current && setShown({ key, url: null }),
    );
    return () => {
      current = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [loads, key]);
  if (!loads) return null;
  return shown?.key === key ? shown.url : undefined;
}

/** A picture drawn where it stands; a click opens it large, named `label`.
 * While it reads it shows that it does; one that can't show, or breaks, is
 * its `words`. `opens` false leaves the click to what holds it, a link. */
export function Picture({
  url,
  alt,
  label,
  words,
  opens = true,
}: {
  url: string | null | undefined;
  alt: string;
  label: string;
  words: ReactNode;
  opens?: boolean;
}) {
  const [broken, setBroken] = useState<string>();
  const [large, setLarge] = useState(false);
  // The width an image with none of its own draws at (an SVG with only a
  // viewBox lays out at nothing): the one the browser reads from it.
  const [natural, setNatural] = useState<{ url: string; width: number }>();
  if (url === undefined)
    return (
      <span className="conversation-image" data-loading="">
        <Working label="Loading the image" />
      </span>
    );
  if (url === null || broken === url) return words;
  const image = (
    <img
      src={url}
      alt={alt}
      loading="lazy"
      onError={() => setBroken(url)}
      onLoad={(event) => {
        const drawn = event.currentTarget;
        if (!drawn.getBoundingClientRect().width && drawn.naturalWidth)
          setNatural({ url, width: drawn.naturalWidth });
      }}
      {...(natural?.url === url ? { style: { width: natural.width } } : {})}
    />
  );
  if (!opens) return image;
  return (
    <>
      <button
        type="button"
        className="conversation-image"
        aria-haspopup="dialog"
        aria-label={alt ? undefined : label}
        onClick={() => setLarge(true)}
      >
        {image}
      </button>
      {large && <LargeView src={url} alt={label} onClose={() => setLarge(false)} />}
    </>
  );
}

/** An image in an answer, drawn where it stands; a click opens it large. A
 * web or `data:` image loads directly; a local one only through the host; an
 * SVG always draws as an image, never as markup. One that can't show, or
 * breaks, shows its words and address. */
export function MarkdownImage({ src, alt }: { src: string; alt: string }) {
  const inLink = useContext(InLink);
  const host = useContext(ConversationHostContext);
  const owner = useContext(AnswerOwner);
  const source = imageSource(src);
  const documentImage = useContext(DocumentImage);
  const localFile = source === "local" ? documentImage?.(src) : undefined;
  const read = documentImage ? undefined : host?.image;
  // The owner by its value: the same conversation drawn again reads nothing again.
  const local = useHostImage(
    localFile?.key ?? `${JSON.stringify(owner ?? null)} ${src}`,
    localFile?.read ?? (source === "local" && read ? () => read(src, owner) : undefined),
  );
  return (
    <Picture
      url={source === "remote" || source === "data" ? src : local}
      alt={alt}
      label={alt || src}
      words={<Words alt={alt} src={src} />}
      opens={!inLink}
    />
  );
}
