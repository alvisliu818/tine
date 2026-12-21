// A raw-HTML `<img>` pointing at a graph asset (`../assets/…`) is rendered by
// loading the asset through the graph asset cache; the original `<details>`
// markup is kept in place.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";

const acquireAssetBlob = vi.fn(() => Promise.resolve({ url: "blob:asset", release: () => {} }));

vi.mock("../assetCache", async (orig) => ({
  ...(await orig<typeof import("../assetCache")>()),
  acquireAssetBlob: (...args: Parameters<typeof acquireAssetBlob>) => acquireAssetBlob(...args),
  acquireCachedAssetBlob: () => undefined,
}));

import { AstBody } from "./body";
import { initParser } from "./parse";
import { resetStore } from "../document";
import { loadSingle } from "../document/workingSet";
import { setGraphMeta } from "../graphSession";

beforeAll(async () => {
  await initParser();
});
afterEach(() => {
  vi.restoreAllMocks();
  acquireAssetBlob.mockClear();
  resetStore();
  setGraphMeta(null);
  document.body.innerHTML = "";
});

async function mount(raw: string) {
  loadSingle({ name: "Test", kind: "page", title: "Test", pre_block: null, blocks: [{ id: "body", raw, collapsed: false, children: [] }], format: "md" });
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => AstBody({ raw, blockId: "body" }), host);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  return { host, dispose };
}

describe("raw HTML image rendering", () => {
  it("resolves a details block's graph image src to a blob URL and keeps the markup", async () => {
    const raw = [
      "<details>",
      "<summary>点击展开：工具按业务领域分组</summary>",
      '<img src="../assets/day08_工具领域分组.jpg" alt="工具按业务领域分组" />',
      "</details>",
    ].join("\n");
    const { host, dispose } = await mount(raw);
    const details = host.querySelector(".raw-html details");
    expect(details).not.toBeNull();
    expect(details!.querySelector("summary")?.textContent).toBe("点击展开：工具按业务领域分组");
    const img = details!.querySelector("img")!;
    expect(img.getAttribute("alt")).toBe("工具按业务领域分组");
    await vi.waitFor(() => expect(img.getAttribute("src")).toBe("blob:asset"));
    expect(acquireAssetBlob).toHaveBeenCalledWith("day08_工具领域分组.jpg");
    dispose();
  });

  it("leaves web image srcs alone", async () => {
    const raw = '<details><summary>x</summary><img src="https://example.test/a.png" alt="web" /></details>';
    const { host, dispose } = await mount(raw);
    const img = host.querySelector(".raw-html img")!;
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(img.getAttribute("src")).toBe("https://example.test/a.png");
    expect(acquireAssetBlob).not.toHaveBeenCalled();
    dispose();
  });
});
