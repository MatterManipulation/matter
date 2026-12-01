import type { QuarkReview } from "../sdk/desktop.ts";

/** What Matter's agent is asked when the person wants the reviewed code read
 * first: the copy's files, by reading them alone. */
export const reviewRequest = ({
  quark,
  folder,
  source,
}: Pick<QuarkReview, "quark" | "folder" | "source">) =>
  `Review the code of ${quark.title} in ${JSON.stringify(folder)} before I install it, by reading it: don't install its packages or run any of it. Start a read-only subagent in the background for it, so we can go on talking, and tell me what it finds. It comes from ${JSON.stringify(source.url)}${source.path === undefined ? "" : `, folder ${JSON.stringify(source.path)}`}, commit ${source.commit}.`;

/** The same for several updates on one card, each by its folder and commit. */
export const reviewRequests = (
  reviews: readonly Pick<QuarkReview, "quark" | "folder" | "source">[],
) =>
  reviews.length === 1 && reviews[0]
    ? reviewRequest(reviews[0])
    : `Review the code of these updates before I take them, by reading it: don't install their packages or run any of it. Start a read-only subagent in the background for it, so we can go on talking, and tell me what it finds.\n${reviews
        .map(
          ({ quark, folder, source }) =>
            `- ${quark.title} in ${JSON.stringify(folder)}, from ${JSON.stringify(source.url)}${source.path === undefined ? "" : `, folder ${JSON.stringify(source.path)}`}, commit ${source.commit}.`,
        )
        .join("\n")}`;
