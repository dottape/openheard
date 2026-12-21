import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { themeScriptProps } from "./visitor-theme";

it("keeps the workspace key in an escaped attribute and the first-paint script static", () => {
  const id = 'a"</script><b>';
  const props = themeScriptProps(id, "light");
  expect(props["data-theme-key"]).toBe("openheard:theme:" + id);
  expect(props.dangerouslySetInnerHTML).toEqual(themeScriptProps("other", "dark").dangerouslySetInnerHTML);
  const html = renderToStaticMarkup(createElement("script", props));
  expect(html).toContain('data-theme-key="openheard:theme:a&quot;&lt;/script&gt;&lt;b&gt;"');
  expect(html.match(/<\/script>/g)).toHaveLength(1);
});
