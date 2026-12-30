// Exact-duplicate cleanup moves unreferenced copies straight to the trash
// without appending body blocks, and skips copies that still have backlinks.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import type { PageRead, SimilarOverview as Overview } from "../types";
import { backend } from "../backend";
import { closeSimilarOverview, openSimilarOverview } from "../similarOverviewState";
import { unignoreAllSimilarPairs } from "../similarIgnored";
import { setToasts, toasts } from "../toasts";

const deletePage = vi.hoisted(() => vi.fn());
const flushAll = vi.hoisted(() => vi.fn());
vi.mock("../document", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../document")>()),
  deletePage,
  flushAll,
}));

import { SimilarOverview } from "./SimilarOverview";

const pageRead = (name: string): PageRead => ({
  id: `pages/${name}.md`, name, title: name, kind: "page", pre_block: null,
  blocks: [{ id: `${name}-0`, raw: `- ${name}`, collapsed: false, children: [] }],
});

const exactOverview: Overview = {
  clusters: [{
    relation: "exact",
    score: 1,
    pages: [
      { name: "Keep", kind: "page" },
      { name: "Source", kind: "page" },
      { name: "Referenced", kind: "page" },
    ],
  }],
  more_clusters: 0,
  topics: [],
  more_topics: 0,
};

function mount() {
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => <SimilarOverview />, host);
  return { host, dispose };
}

beforeEach(() => {
  Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {}, configurable: true });
  deletePage.mockReset().mockResolvedValue(true);
  flushAll.mockReset().mockResolvedValue(true);
  vi.spyOn(backend(), "getPage").mockImplementation(async (name) => pageRead(name));
});

afterEach(() => {
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  closeSimilarOverview();
  unignoreAllSimilarPairs();
  setToasts([]);
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("cleans unreferenced exact copies and skips copies with page backlinks", async () => {
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue(exactOverview);
  vi.spyOn(backend(), "pageBacklinkCounts").mockResolvedValue([
    [["pages/Keep.md", 0], ["pages/Source.md", 0], ["pages/Referenced.md", 3]],
    [],
    "1",
  ]);
  const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-clean]")).toBeTruthy());
    (host.querySelector("[data-similar-clean]") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    const text = confirm.mock.calls[0][0] as string;
    expect(text).toContain("without appending");
    expect(text).toContain("1 identical copies");
    expect(text).toContain("1 more copies are still referenced");
    await vi.waitFor(() => expect(deletePage).toHaveBeenCalledTimes(1));
    expect(deletePage.mock.calls[0]).toEqual([
      "Source", "page", undefined, expect.any(Function), expect.any(Function),
    ]);
    await vi.waitFor(() => expect(toasts().some((toast) =>
      toast.kind === "success" && toast.message === "Moved 1 identical copies to the recoverable trash.")).toBe(true));
    expect(toasts().some((toast) =>
      toast.kind === "info" && toast.message === "Skipped 1 copies that are still referenced or no longer exist.")).toBe(true);
    expect(flushAll).toHaveBeenCalledTimes(1);
  } finally { dispose(); }
});

it("does not offer deletion when every extra copy still has backlinks", async () => {
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue(exactOverview);
  vi.spyOn(backend(), "pageBacklinkCounts").mockResolvedValue([
    [["pages/Keep.md", 0], ["pages/Source.md", 1], ["pages/Referenced.md", 3]],
    [],
    "1",
  ]);
  const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-clean]")).toBeTruthy());
    (host.querySelector("[data-similar-clean]") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(toasts().some((toast) =>
      toast.kind === "info" && toast.message === "No copies can be cleaned safely: they are still referenced or no longer exist.")).toBe(true));
    expect(confirm).not.toHaveBeenCalled();
    expect(deletePage).not.toHaveBeenCalled();
  } finally { dispose(); }
});

it("cleans only exact groups shown by the filter and leaves near groups alone", async () => {
  const overview: Overview = {
    clusters: [
      { relation: "exact", score: 1, pages: [{ name: "Keep", kind: "page" }, { name: "Source", kind: "page" }] },
      { relation: "near", score: 0.82, pages: [{ name: "Near A", kind: "page" }, { name: "Near B", kind: "page" }] },
    ],
    more_clusters: 0,
    topics: [],
    more_topics: 0,
  };
  const similar = vi.spyOn(backend(), "similarOverview" as never)
    .mockResolvedValueOnce(overview)
    .mockResolvedValue({ clusters: [overview.clusters[1]], more_clusters: 0, topics: [], more_topics: 0 });
  vi.spyOn(backend(), "pageBacklinkCounts").mockResolvedValue([
    [["pages/Keep.md", 0], ["pages/Source.md", 0]],
    [],
    "1",
  ]);
  const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(2));
    expect(host.querySelector("[data-similar-clean-shown]")).toBeNull();
    (host.querySelector("[data-similar-filter='exact']") as HTMLButtonElement).click();
    const button = await vi.waitFor(() => {
      const node = host.querySelector<HTMLButtonElement>("[data-similar-clean-shown]");
      expect(node).toBeTruthy();
      return node!;
    });
    expect(button.textContent).toBe("Clean shown exact copies (1)");
    button.click();
    await vi.waitFor(() => expect(deletePage).toHaveBeenCalledTimes(1));
    expect(deletePage.mock.calls[0]?.[0]).toBe("Source");
    await vi.waitFor(() => expect(similar.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(confirm.mock.calls[0]?.[0]).toContain("Keep “Keep”");
  } finally { dispose(); }
});

it("does not delete copies when pending edits fail to save first", async () => {
  flushAll.mockResolvedValue(false);
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue(exactOverview);
  const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-clean]")).toBeTruthy());
    (host.querySelector("[data-similar-clean]") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(toasts().some((toast) =>
      toast.kind === "error" && toast.message === "Resolve unsaved pages before cleaning duplicate copies.")).toBe(true));
    expect(confirm).not.toHaveBeenCalled();
    expect(deletePage).not.toHaveBeenCalled();
  } finally { dispose(); }
});