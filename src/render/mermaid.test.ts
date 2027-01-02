import { describe, expect, it } from "vitest";
import { isMermaidLang, mermaidErrorMessage, renderMermaid } from "./mermaid";

describe("mermaid rendering", () => {
  it("recognizes only the mermaid fence language (case-insensitive, trimmed)", () => {
    expect(isMermaidLang("mermaid")).toBe(true);
    expect(isMermaidLang(" Mermaid ")).toBe(true);
    expect(isMermaidLang("mmd")).toBe(false);
    expect(isMermaidLang("")).toBe(false);
  });

  it("draws a flowchart into an SVG string with its own root id", async () => {
    const result = await renderMermaid("flowchart LR\n  A[Start] --> B[End]", "light");
    expect(result.svg).toContain("<svg");
    expect(result.svg).toContain("Start");
    expect(result.width).toBeGreaterThan(0);
    expect(result.height).toBeGreaterThan(0);
    expect(result.svg).toMatch(/id="tine-mermaid-\d+"/);
    expect(result.svg).not.toMatch(/<script/i);
    expect(result.svg).not.toMatch(/\son\w+\s*=\s*["']/i);
  });

  it("escapes label HTML under strict security", async () => {
    const result = await renderMermaid(
      'flowchart LR\n  A["<img src=x onerror=alert(1)><b>bold</b>"] --> B',
      "light",
    );
    expect(result.svg).not.toMatch(/<img\b/i);
    expect(result.svg).not.toMatch(/\bonerror\s*=\s*["']/i);
    expect(result.svg).not.toContain("<b>bold</b>");
  });

  it("follows the requested theme and keeps concurrent roots distinct", async () => {
    const [light, dark] = await Promise.all([
      renderMermaid("flowchart LR\n  A --> B", "light"),
      renderMermaid("flowchart LR\n  A --> B", "dark"),
    ]);
    const rootId = (svg: string) => svg.match(/<svg[^>]*\bid="([^"]+)"/)?.[1];
    expect(rootId(light.svg)).toBeTruthy();
    expect(rootId(light.svg)).not.toBe(rootId(dark.svg));
    expect(light.svg).not.toBe(dark.svg);
    expect(light.svg).toContain("--mermaid-mainBkg,#f0f1fe");
    expect(dark.svg).toContain("--mermaid-mainBkg,#23254a");
  });

  it("rejects invalid source with a line/column message", async () => {
    const error = await renderMermaid("flowchart LR\n  A -->\n", "light").catch((reason) => reason);
    expect(error).toBeInstanceOf(Error);
    const message = mermaidErrorMessage(error);
    expect(message).toMatch(/line 2/i);
    expect(message).toMatch(/expected/i);
  });
});
