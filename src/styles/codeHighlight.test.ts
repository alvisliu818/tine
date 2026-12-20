import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync("src/styles/codeHighlight.css", "utf8");

// A block looked only partly highlighted because highlight.js 11 names tokens
// app.css never styled; every one of them gets a colour here.
it("colours every highlight.js token name the base stylesheet leaves out", () => {
  for (const name of [
    "hljs-property",
    "hljs-attribute",
    "hljs-tag",
    "hljs-operator",
    "hljs-punctuation",
    "hljs-selector-class",
    "hljs-doctag",
    "hljs-addition",
    "hljs-deletion",
    "hljs-emphasis",
    "hljs-strong",
    "hljs-link",
  ]) {
    expect(css).toContain(`.${name}`);
  }
  // Theme variables only: a light or dark palette keeps working.
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
});

it("loads after the .hljs base stylesheet it extends", () => {
  const main = readFileSync("src/main.tsx", "utf8");
  expect(main.indexOf("styles/app.css")).toBeLessThan(main.indexOf("styles/codeHighlight.css"));
});
