import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { QuarkIcon } from "../src/ui/QuarkIcon.tsx";

test("an icon's address can't end the CSS url it is drawn with", () => {
  const markup = renderToStaticMarkup(<QuarkIcon url={'data:x") red; background: url("evil'} />);
  expect(markup).not.toContain('") red');
  expect(markup).toContain("\\22 ");
});
