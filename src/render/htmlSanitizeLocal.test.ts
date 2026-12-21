// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { localImagePath, rawHtmlPresentation } from "./htmlSanitize";

/** Paths for exactly the sanitized image sequence (the DOM owner of presentation). */
const rawHtmlLocalImages = (text: string): (string | null)[] => rawHtmlPresentation(text).localImages;

describe("localImagePath — classify a raw-HTML <img> src", () => {
  it("web / data / blob URLs are not local", () => {
    expect(localImagePath("https://x.com/a.png")).toBeNull();
    expect(localImagePath("http://x.com/a.png")).toBeNull();
    expect(localImagePath("data:image/png;base64,AAAA")).toBeNull();
    expect(localImagePath("blob:abcd")).toBeNull();
  });
  it("relative and protocol-relative paths are not local (nothing to resolve against)", () => {
    expect(localImagePath("img/rel.png")).toBeNull();
    expect(localImagePath("//host/share/a.png")).toBeNull();
  });
  it("absolute unix paths", () => {
    expect(localImagePath("/home/m/a.png")).toBe("/home/m/a.png");
  });
  it("file:// URLs are stripped to a filesystem path", () => {
    expect(localImagePath("file:///home/m/a.png")).toBe("/home/m/a.png");
  });
  it("percent-encoding is decoded", () => {
    expect(localImagePath("file:///home/m/a%20b.png")).toBe("/home/m/a b.png");
  });
  it("windows drive + UNC paths", () => {
    expect(localImagePath("C:\\pics\\a.png")).toBe("C:\\pics\\a.png");
    expect(localImagePath("file:///C:/pics/a.png")).toBe("C:/pics/a.png");
    expect(localImagePath("\\\\host\\share\\a.png")).toBe("\\\\host\\share\\a.png");
  });
});

describe("rawHtmlLocalImages — aligns 1:1 with <img> document order", () => {
  it("mixes external and local, preserving order and nulls", () => {
    const text = '<img src="https://x/a.png"/> mid <img src="/home/m/b.png"/> end <img src="data:image/png;base64,Z"/>';
    expect(rawHtmlLocalImages(text)).toEqual([null, "/home/m/b.png", null]);
  });
  it("no <img> → empty", () => {
    expect(rawHtmlLocalImages("<ins>x</ins> and <kbd>C</kbd>")).toEqual([]);
  });
  it("single-quoted and unquoted srcs", () => {
    expect(rawHtmlLocalImages("<img src='/a/b.png'>")).toEqual(["/a/b.png"]);
    expect(rawHtmlLocalImages("<img src=/a/b.png>")).toEqual(["/a/b.png"]);
  });
});

it("D29: comments and quoted attribute delimiters cannot redirect local images", () => {
  expect(rawHtmlLocalImages('<!-- <img src="/tmp/phantom.png"> --><img src="https://example.test/real.png">')).toEqual([null]);
  expect(rawHtmlLocalImages('<img title=">" src="/tmp/real.png">')).toEqual(["/tmp/real.png"]);
});

describe("rawHtmlGraphImages — relative graph resources align with <img> order", () => {
  const graphImages = (text: string) => rawHtmlPresentation(text).graphImages;
  it("records relative srcs and leaves web, local, protocol-relative and data srcs null", () => {
    const text = [
      '<img src="https://x/a.png"/>',
      '<img src="../assets/b.png"/>',
      '<img src="assets/c.png"/>',
      '<img src="/home/m/d.png"/>',
      '<img src="//host/e.png"/>',
      '<img src="data:image/png;base64,Z"/>',
    ].join("");
    expect(graphImages(text)).toEqual([null, "../assets/b.png", "assets/c.png", null, null, null]);
    expect(rawHtmlLocalImages(text)).toEqual([null, null, null, "/home/m/d.png", null, null]);
  });
  it("keeps a details container's summary and img while projecting the image", () => {
    const text = '<details><summary>点击展开：工具按业务领域分组</summary><img src="../assets/工具.jpg" alt="工具按业务领域分组" /></details>';
    const shown = rawHtmlPresentation(text);
    expect(shown.graphImages).toEqual(["../assets/工具.jpg"]);
    expect(shown.html).toContain("<details>");
    expect(shown.html).toContain("<summary>点击展开：工具按业务领域分组</summary>");
    expect(shown.html).toContain('<img src="../assets/工具.jpg" alt="工具按业务领域分组">');
  });
});
