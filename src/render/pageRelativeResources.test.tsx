import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { InlineText } from "./inline";
import { initParser } from "./parse";
import { resetStore } from "../document";
import { loadSingle } from "../document/workingSet";
import { backend } from "../backend";
import { clearAssetBlobCache } from "../assetCache";
import { setPageRelativeResources } from "../resourcePath";
import * as panes from "../panes";

beforeAll(() => initParser());
afterEach(() => {
  setPageRelativeResources(false);
  resetStore();
  clearAssetBlobCache();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function loadNotePage(raw: string) {
  loadSingle({
    id: "notes/Note.md",
    name: "Note",
    kind: "page",
    title: "Note",
    pre_block: null,
    blocks: [{ id: "b1", raw, collapsed: false, children: [] }],
  });
}

it("loads a note-relative image from the owning page directory", async () => {
  setPageRelativeResources(true);
  loadNotePage("![photo](./photo.png)");
  vi.stubGlobal("URL", { createObjectURL: () => "blob:photo", revokeObjectURL: vi.fn() });
  const read = vi.spyOn(backend(), "readAsset").mockResolvedValue(new Uint8Array([1, 2, 3]));
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => <InlineText text="![photo](./photo.png)" blockId="b1" />, host);
  try {
    await vi.waitFor(() => expect(host.querySelector("img.inline-image")).not.toBeNull());
    expect(read.mock.calls[0]?.[0]).toBe("/notes/photo.png");
  } finally {
    dispose();
  }
});

it("opens a note-relative PDF with its resolved graph path", async () => {
  setPageRelativeResources(true);
  loadNotePage("![paper](../docs/report.pdf)");
  const openPdf = vi.spyOn(panes, "openPdf").mockImplementation(() => null);
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => <InlineText text="![paper](../docs/report.pdf)" blockId="b1" />, host);
  try {
    const link = await vi.waitFor(() => {
      const el = host.querySelector<HTMLAnchorElement>("a.pdf-link");
      expect(el).not.toBeNull();
      return el!;
    });
    link.click();
    expect(openPdf).toHaveBeenCalledWith("/docs/report.pdf", "paper");
  } finally {
    dispose();
  }
});

it("resolves assets/ links from the note directory instead of the legacy assets route", () => {
  setPageRelativeResources(true);
  loadNotePage("[data](assets/data.txt)");
  const openGraphFile = vi.spyOn(backend(), "openGraphFile").mockResolvedValue(undefined);
  const openAsset = vi.spyOn(backend(), "openAsset").mockResolvedValue(undefined);
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => <InlineText text="[data](assets/data.txt)" blockId="b1" />, host);
  try {
    host.querySelector<HTMLAnchorElement>("a")!.click();
    expect(openGraphFile).toHaveBeenCalledWith("notes/assets/data.txt", backend().graphBindingGeneration(), "link");
    expect(openAsset).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it("reads an assets/ image from the exact vault path", async () => {
  setPageRelativeResources(true);
  loadNotePage("![photo](../assets/photo.png)");
  vi.stubGlobal("URL", { createObjectURL: () => "blob:photo", revokeObjectURL: vi.fn() });
  const read = vi.spyOn(backend(), "readAsset").mockResolvedValue(new Uint8Array([1, 2, 3]));
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => <InlineText text="![photo](../assets/photo.png)" blockId="b1" />, host);
  try {
    await vi.waitFor(() => expect(host.querySelector("img.inline-image")).not.toBeNull());
    expect(read.mock.calls[0]?.[0]).toBe("/assets/photo.png");
  } finally {
    dispose();
  }
});