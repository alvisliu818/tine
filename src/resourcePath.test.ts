import { afterEach, describe, expect, it } from "vitest";
import { pageRelativeResourcesEnabled, resolveFromPageDir, resolveResourcePath, setPageRelativeResources } from "./resourcePath";
import { fileLinkTarget, graphRelative } from "./render/relativeFileLink";

afterEach(() => setPageRelativeResources(false));

describe("resolveFromPageDir", () => {
  it("resolves from the owning page directory and keeps in-graph paths", () => {
    expect(resolveFromPageDir("img.png", "notes/a.md")).toEqual({ kind: "graph", path: "notes/img.png" });
    expect(resolveFromPageDir("./sub/../img.png", "notes/a.md")).toEqual({ kind: "graph", path: "notes/img.png" });
    expect(resolveFromPageDir("../assets/a.png", "notes/sub/a.md")).toEqual({ kind: "graph", path: "notes/assets/a.png" });
    expect(resolveFromPageDir("../assets/a.png", "notes/a.md")).toEqual({ kind: "graph", path: "assets/a.png" });
  });
  it("retains parent steps that leave the graph root", () => {
    expect(resolveFromPageDir("../out.png", "note.md")).toEqual({ kind: "outside", path: "../out.png" });
    expect(resolveFromPageDir("../assets/out.png", "note.md")).toEqual({ kind: "outside", path: "../assets/out.png" });
  });
});

describe("resolveResourcePath", () => {
  it("keeps legacy assets-relative names when page-relative resolution is off", () => {
    expect(pageRelativeResourcesEnabled()).toBe(false);
    expect(resolveResourcePath("../assets/photo.png")).toBe("photo.png");
    expect(resolveResourcePath("./photo.png")).toBeNull();
    expect(resolveResourcePath("https://example.com/a.png")).toBeNull();
  });

  it("resolves page-relative images, audio/video and PDFs against the note folder", () => {
    setPageRelativeResources(true);
    expect(resolveResourcePath("./photo.png", "notes/a.md")).toBe("/notes/photo.png");
    expect(resolveResourcePath("photo.png", "notes/a.md")).toBe("/notes/photo.png");
    expect(resolveResourcePath("../media/clip.mp4", "notes/a.md")).toBe("/media/clip.mp4");
    expect(resolveResourcePath("sub/report.pdf", "notes/a.md")).toBe("/notes/sub/report.pdf");
    expect(resolveResourcePath("./my%20photo.png", "notes/a.md")).toBe("/notes/my photo.png");
    expect(resolveResourcePath("./photo.png?v=2#top", "notes/a.md")).toBe("/notes/photo.png");
  });

  it("resolves assets/ paths relative to the page like every other local path", () => {
    setPageRelativeResources(true);
    expect(resolveResourcePath("../assets/photo.png", "notes/a.md")).toBe("/assets/photo.png");
    expect(resolveResourcePath("assets/photo.png", "notes/a.md")).toBe("/notes/assets/photo.png");
    expect(resolveResourcePath("/img/photo.png", "notes/a.md")).toBe("/img/photo.png");
    expect(resolveResourcePath("/assets/photo.png", "notes/a.md")).toBe("/assets/photo.png");
  });

  it("refuses paths above the vault root and remote URLs", () => {
    setPageRelativeResources(true);
    expect(resolveResourcePath("../assets/photo.png", "note.md")).toBeNull();
    expect(resolveResourcePath("../outside.png", "note.md")).toBeNull();
    expect(resolveResourcePath("https://example.com/a.png", "notes/a.md")).toBeNull();
    expect(resolveResourcePath("data:image/png;base64,AAAA", "notes/a.md")).toBeNull();
    expect(resolveResourcePath("C:/pictures/a.png", "notes/a.md")).toBeNull();
    expect(resolveResourcePath("", "notes/a.md")).toBeNull();
  });
});

describe("fileLinkTarget with a page path", () => {
  it("resolves relative links from the owning page on page-relative hosts", () => {
    expect(graphRelative("notes/a.md")).toEqual({ kind: "graph", path: "notes/a.md" });
    setPageRelativeResources(true);
    expect(fileLinkTarget("./other.md", undefined, "notes/a.md")).toEqual({ kind: "graph", path: "notes/other.md" });
    expect(fileLinkTarget("../docs/a.pdf", undefined, "notes/a.md")).toEqual({ kind: "graph", path: "docs/a.pdf" });
    expect(fileLinkTarget("../../out.pdf", undefined, "notes/a.md")).toEqual({ kind: "outside", reason: "escapes", path: "../out.pdf" });
  });

  it("keeps graph-root resolution when the host is not page-relative", () => {
    expect(fileLinkTarget("./other.md", undefined, "notes/a.md")).toEqual({ kind: "graph", path: "other.md" });
  });
});