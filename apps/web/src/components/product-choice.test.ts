import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { ProductOptions } from "./product-choice";
import { productChoices, productLabel, type ProductChoice } from "@/lib/products";

function options(value: ProductChoice | null) {
  return renderToStaticMarkup(createElement(ProductOptions, { value, onChange: () => {} }));
}

test("signup requires a deliberate product choice", () => {
  const html = options(null);
  expect(html).toContain("<legend");
  expect(html.match(/type="radio"/g)).toHaveLength(productChoices.length);
  expect(html.match(/required=""/g)).toHaveLength(productChoices.length);
  expect(html).not.toContain('checked=""');
  for (const product of productChoices) expect(html).toContain(productLabel(product));
});

test("members see exactly their saved choice selected", () => {
  for (const product of productChoices) {
    const radios = options(product).match(/<input[^>]+>/g) ?? [];
    const selected = radios.filter((input) => input.includes('checked=""'));
    expect(selected).toHaveLength(1);
    expect(selected[0]).toContain(`value="${product}"`);
  }
});
