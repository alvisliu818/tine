// Similar-pages rows under the page title: exact/near duplicates and topic
// neighbours are separate rows of real page links, and clicking one opens it.
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { PageView } from "./Page";
import { applySidebarSession } from "../ui";
import { backend } from "../backend";
import { initParser } from "../render/parse";
import { loadSingle } from "../document/workingSet";
import { resetStore, setPageProperty } from "../document";
import { mainPaneRouter, resetTabsToJournals, route } from "../router";
import { refreshPageIndex, resetPageIndex } from "../pageIndex";
import type { PageInventoryEntry, SimilarPages } from "../types";
import { unignoreAllSimilarPairs } from "../similarIgnored";
import { resetSimilarSettingsForTests, setSimilarRowVisible } from "../similarSettings";
import { closeSimilarOverview, similarOverviewOpen, takeSimilarOverviewPair, takeSimilarOverviewRequest } from "../similarOverviewState";
import { setToasts, toasts } from "../toasts";

vi.mock("./LinkedReferences", () => ({ LinkedReferences: () => <div class="linked-references">Linked References</div> }));
vi.mock("./UnlinkedReferences", () => ({ UnlinkedReferences: () => <div>Unlinked References</div> }));
vi.mock("./TaggedPages", () => ({ TaggedPages: () => null }));
beforeAll(initParser);
afterEach(() => {
  applySidebarSession({ right: false, items: [] });
  closeSimilarOverview();
  unignoreAllSimilarPairs();
  resetSimilarSettingsForTests(true);
  resetStore();
  resetTabsToJournals();
  resetPageIndex();
  setToasts([]);
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const existing = (name: string): PageInventoryEntry => ({
  key: name.toLowerCase(), name, is_journal: false, day: null,
  target: { kind: "existing", id: `pages/${name}.md`, others: [] },
});

async function pagesGraph(extra: string[] = [], preBlocks: Record<string, string> = {}) {
  const names = ["Target", "Copy", "Close", "Topic", ...extra];
  vi.spyOn(backend(), "pageInventory").mockResolvedValue({ rev: "1", entries: names.map(existing) });
  await refreshPageIndex();
  const page = (name: string) => ({ id: `pages/${name}.md`, name, title: name, kind: "page" as const, pre_block: preBlocks[name] ?? null, blocks: [] });
  const pages = Object.fromEntries(names.map((name) => [name, page(name)]));
  vi.spyOn(backend(), "getPage").mockImplementation(async (name) => pages[name as keyof typeof pages] ?? null);
  vi.spyOn(backend(), "getPageByPath").mockImplementation(async (path) => Object.values(pages).find((dto) => dto.id === path) ?? null);
  vi.spyOn(backend(), "pageAliasGroup").mockResolvedValue({ aliases: [], pages: [] });
  for (const dto of Object.values(pages)) loadSingle(dto);
}

const names = (host: HTMLElement, selector: string) =>
  [...host.querySelectorAll(`${selector} a.page-ref`)].map((link) => link.textContent);

function mountMain(name: string) {
  mainPaneRouter.openPage(name, "page");
  const host = document.createElement("div");
  document.body.append(host);
  return { host, dispose: render(() => <PageView />, host) };
}

it("shows exact, nearly-identical and related-topic rows under the page title and opens the clicked page", async () => {
  await pagesGraph();
  const answer: SimilarPages = {
    name: "Target",
    items: [
      { name: "Copy", kind: "page", relation: "exact", score: 1 },
      { name: "Close", kind: "page", relation: "near", score: 0.82 },
      { name: "Topic", kind: "page", relation: "topic", score: 0.45 },
    ],
  };
  const similar = vi.spyOn(backend(), "similarPages" as never).mockResolvedValue(answer);
  const { host, dispose } = mountMain("Target");
  try {
    await vi.waitFor(() => expect(names(host, "[data-similar-pages='exact']")).toEqual(["Copy"]));
    expect(names(host, "[data-similar-pages='near']")).toEqual(["Close"]);
    expect(names(host, "[data-similar-pages='topic']")).toEqual(["Topic"]);
    expect(host.querySelector("[data-similar-pages='exact']")?.textContent).toContain("Exact duplicates");
    expect(host.querySelector("[data-similar-pages='near']")?.textContent).toContain("Nearly identical");
    expect(host.querySelector("[data-similar-pages='topic']")?.textContent).toContain("Related topic");
    expect(host.querySelectorAll("[data-similar-relation='exact']")).toHaveLength(1);
    // Rows sit below the page title (DOM order).
    const title = host.querySelector("h1.page-title")!;
    const row = host.querySelector("[data-similar-pages='near']")!;
    expect(title.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(similar).toHaveBeenCalledWith("Target", true);
    ([...host.querySelectorAll<HTMLElement>("[data-similar-pages='near'] a.page-ref")].find((el) => el.textContent === "Close")!).click();
    expect(route()).toMatchObject({ kind: "page", name: "Close" });
  } finally { dispose(); }
});

it("shows name-similar documents in their own row under the page title", async () => {
  await pagesGraph(["Twin"]);
  const answer: SimilarPages = {
    name: "Target",
    items: [{ name: "Twin", kind: "page", relation: "name", score: 1 }],
  };
  vi.spyOn(backend(), "similarPages" as never).mockResolvedValue(answer);
  const { host, dispose } = mountMain("Target");
  try {
    await vi.waitFor(() => expect(names(host, "[data-similar-pages='name']")).toEqual(["Twin"]));
    expect(host.querySelector("[data-similar-pages='name']")?.textContent).toContain("Similar name");
    expect(host.querySelector(".similar-ignore-all")?.textContent).toBe("Ignore all (1)");
    const title = host.querySelector("h1.page-title")!;
    const row = host.querySelector("[data-similar-pages='name']")!;
    expect(title.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const ignoreAll = host.querySelector<HTMLButtonElement>(".similar-ignore-all")!;
    ignoreAll.click();
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-chip")).toHaveLength(0));
    expect(toasts().some((toast) => toast.message === "Ignored 1 similar-page links.")).toBe(true);
  } finally { dispose(); }
});

it("opens the overview directly on the pair chosen from a page-header chip", async () => {
  await pagesGraph();
  const answer: SimilarPages = {
    name: "Target",
    items: [{ name: "Close", kind: "page", relation: "near", score: 0.82 }],
  };
  vi.spyOn(backend(), "similarPages" as never).mockResolvedValue(answer);
  const { host, dispose } = mountMain("Target");
  try {
    await vi.waitFor(() => expect(names(host, "[data-similar-pages='near']")).toEqual(["Close"]));
    const compare = host.querySelector<HTMLButtonElement>("[data-similar-pages='near'] .similar-chip-compare")!;
    expect(compare).toBeTruthy();
    compare.click();
    expect(similarOverviewOpen()).toBe(true);
    expect(takeSimilarOverviewPair()).toEqual({
      a: { name: "Target", kind: "page" },
      b: { name: "Close", kind: "page" },
    });
  } finally { dispose(); }
});

it("opens the merge preview directly from a page-header chip", async () => {
  await pagesGraph();
  const answer: SimilarPages = {
    name: "Target",
    items: [{ name: "Close", kind: "page", relation: "near", score: 0.82 }],
  };
  vi.spyOn(backend(), "similarPages" as never).mockResolvedValue(answer);
  const { host, dispose } = mountMain("Target");
  try {
    await vi.waitFor(() => expect(names(host, "[data-similar-pages='near']")).toEqual(["Close"]));
    const merge = host.querySelector<HTMLButtonElement>("[data-similar-pages='near'] .similar-chip-merge")!;
    expect(merge).toBeTruthy();
    merge.click();
    expect(similarOverviewOpen()).toBe(true);
    expect(takeSimilarOverviewRequest()).toEqual({
      mode: "merge",
      pair: {
        a: { name: "Target", kind: "page" },
        b: { name: "Close", kind: "page" },
      },
    });
  } finally { dispose(); }
});

it("collapses long similar rows with a per-row show more toggle", async () => {
  const extras = Array.from({ length: 7 }, (_, index) => `Dup ${index + 1}`);
  await pagesGraph(extras);
  const answer: SimilarPages = {
    name: "Target",
    items: extras.map((name) => ({ name, kind: "page" as const, relation: "exact" as const, score: 1 })),
  };
  vi.spyOn(backend(), "similarPages" as never).mockResolvedValue(answer);
  const { host, dispose } = mountMain("Target");
  try {
    await vi.waitFor(() => expect(names(host, "[data-similar-pages='exact']")).toHaveLength(5));
    expect(names(host, "[data-similar-pages='exact']")).toEqual(["Dup 1", "Dup 2", "Dup 3", "Dup 4", "Dup 5"]);
    expect(host.querySelector(".similar-ignore-all")?.textContent).toBe("Ignore all (7)");
    const more = host.querySelector<HTMLButtonElement>("[data-similar-more='exact']")!;
    expect(more.textContent).toBe("Show 2 more");
    more.click();
    await vi.waitFor(() => expect(names(host, "[data-similar-pages='exact']")).toHaveLength(7));
    expect(host.querySelector("[data-similar-more='exact']")?.textContent).toBe("Show less");
    (host.querySelector("[data-similar-more='exact']") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(names(host, "[data-similar-pages='exact']")).toHaveLength(5));
  } finally { dispose(); }
});

it("ignores all page-header similar rows at once with one undo", async () => {
  await pagesGraph();
  const answer: SimilarPages = {
    name: "Target",
    items: [
      { name: "Copy", kind: "page", relation: "exact", score: 1 },
      { name: "Close", kind: "page", relation: "near", score: 0.82 },
      { name: "Topic", kind: "page", relation: "topic", score: 0.45 },
    ],
  };
  vi.spyOn(backend(), "similarPages" as never).mockResolvedValue(answer);
  const { host, dispose } = mountMain("Target");
  try {
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-chip")).toHaveLength(3));
    const ignoreAll = host.querySelector<HTMLButtonElement>(".similar-ignore-all")!;
    expect(ignoreAll.textContent).toBe("Ignore all (3)");
    ignoreAll.click();
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-chip")).toHaveLength(0));
    expect(host.querySelector(".similar-ignore-all")).toBeNull();
    const undoToast = toasts().find((toast) => toast.action)!;
    expect(undoToast.message).toBe("Ignored 3 similar-page links.");
    undoToast.action!.run();
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-chip")).toHaveLength(3));
    expect(host.querySelector(".similar-ignore-all")?.textContent).toBe("Ignore all (3)");
  } finally { dispose(); }
});

it("restores ignored pairs from the page footer with undo", async () => {
  await pagesGraph();
  const answer: SimilarPages = {
    name: "Target",
    items: [
      { name: "Copy", kind: "page", relation: "exact", score: 1 },
      { name: "Close", kind: "page", relation: "near", score: 0.82 },
      { name: "Topic", kind: "page", relation: "topic", score: 0.45 },
    ],
  };
  vi.spyOn(backend(), "similarPages" as never).mockResolvedValue(answer);
  const { host, dispose } = mountMain("Target");
  try {
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-chip")).toHaveLength(3));
    expect(host.querySelector("[data-similar-restore-ignored]")).toBeNull();
    (host.querySelector(".similar-ignore-all") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-chip")).toHaveLength(0));
    const restore = host.querySelector<HTMLButtonElement>("[data-similar-restore-ignored]")!;
    expect(restore.textContent).toBe("Restore ignored (3)");
    restore.click();
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-chip")).toHaveLength(3));
    const toast = [...toasts()].reverse().find((entry) => entry.action)!;
    expect(toast.message).toBe("Restored 3 ignored similar-page links.");
    toast.action!.run();
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-chip")).toHaveLength(0));
    expect(host.querySelector("[data-similar-restore-ignored]")?.textContent).toBe("Restore ignored (3)");
  } finally { dispose(); }
});

it("expands ignored similar pages in the page footer and restores one with undo", async () => {
  await pagesGraph();
  const answer: SimilarPages = {
    name: "Target",
    items: [
      { name: "Copy", kind: "page", relation: "exact", score: 1 },
      { name: "Close", kind: "page", relation: "near", score: 0.82 },
      { name: "Topic", kind: "page", relation: "topic", score: 0.45 },
    ],
  };
  vi.spyOn(backend(), "similarPages" as never).mockResolvedValue(answer);
  const { host, dispose } = mountMain("Target");
  try {
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-chip")).toHaveLength(3));
    (host.querySelector(".similar-ignore-all") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-chip")).toHaveLength(0));
    const toggle = host.querySelector<HTMLButtonElement>("[data-similar-ignored-toggle]")!;
    expect(toggle.textContent).toBe("Ignored list (3)");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector("[data-similar-ignored-list]")).toBeNull();
    toggle.click();
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-ignored-chip")).toHaveLength(3));
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const copyChip = [...host.querySelectorAll<HTMLElement>(".similar-ignored-chip")]
      .find((chip) => chip.textContent?.includes("Copy"))!;
    copyChip.querySelector<HTMLButtonElement>("[data-similar-restore-pair]")!.click();
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-ignored-chip")).toHaveLength(2));
    expect(names(host, "[data-similar-pages='exact']")).toEqual(["Copy"]);
    const toast = [...toasts()].reverse().find((entry) => entry.action)!;
    expect(toast.message).toBe("Restored similarity with Copy.");
    toast.action!.run();
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-ignored-chip")).toHaveLength(3));
    expect(host.querySelector("[data-similar-pages='exact']")).toBeNull();
  } finally { dispose(); }
});

it("hides both rows when a page has no similar pages", async () => {
  await pagesGraph();
  const similar = vi.spyOn(backend(), "similarPages" as never).mockResolvedValue({ name: "Target", items: [] });
  const { host, dispose } = mountMain("Target");
  try {
    await vi.waitFor(() => expect(similar).toHaveBeenCalledWith("Target", true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(host.querySelector(".page-similar")).toBeNull();
  } finally { dispose(); }
});

it("ignores a pair from its chip and keeps the overview reachable", async () => {
  await pagesGraph();
  const answer: SimilarPages = {
    name: "Target",
    items: [
      { name: "Copy", kind: "page", relation: "exact", score: 1 },
      { name: "Close", kind: "page", relation: "near", score: 0.82 },
      { name: "Topic", kind: "page", relation: "topic", score: 0.45 },
    ],
  };
  vi.spyOn(backend(), "similarPages" as never).mockResolvedValue(answer);
  const { host, dispose } = mountMain("Target");
  try {
    await vi.waitFor(() => expect(names(host, "[data-similar-pages='exact']")).toEqual(["Copy"]));
    expect(names(host, "[data-similar-pages='near']")).toEqual(["Close"]);
    expect(host.querySelectorAll("[data-similar-pages='exact'] .similar-chip-ignore")).toHaveLength(1);
    expect(host.querySelectorAll("[data-similar-pages='near'] .similar-chip-ignore")).toHaveLength(1);
    (host.querySelector("[data-similar-pages='exact'] .similar-chip-ignore") as HTMLElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-pages='exact']")).toBeNull());
    expect(names(host, "[data-similar-pages='near']")).toEqual(["Close"]);
    expect(names(host, "[data-similar-pages='topic']")).toEqual(["Topic"]);
    expect(localStorage.getItem("tine.similarIgnored")).toContain("Copy");
    const undoToast = toasts().find((toast) => toast.action);
    expect(undoToast?.message).toContain("Ignored similarity with Copy");
    undoToast!.action!.run();
    await vi.waitFor(() => expect(names(host, "[data-similar-pages='exact']")).toEqual(["Copy"]));
    (host.querySelector("[data-similar-pages='exact'] .similar-chip-ignore") as HTMLElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-pages='exact']")).toBeNull());
    // The footer stays so the ignored pair can still be restored in the overview.
    expect(host.querySelector(".similar-overview-open")).toBeTruthy();
    (host.querySelector("[data-similar-pages='near'] .similar-chip-ignore") as HTMLElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-pages='near']")).toBeNull());
    (host.querySelector("[data-similar-pages='topic'] .similar-chip-ignore") as HTMLElement).click();
    await vi.waitFor(() => expect(host.querySelector(".page-similar")).toBeNull());
    expect(host.querySelector(".similar-overview-open")).toBeTruthy();
    unignoreAllSimilarPairs();
    await vi.waitFor(() => expect(names(host, "[data-similar-pages='exact']")).toEqual(["Copy"]));
    expect(names(host, "[data-similar-pages='near']")).toEqual(["Close"]);
    expect(names(host, "[data-similar-pages='topic']")).toEqual(["Topic"]);
  } finally { dispose(); }
});

it("hides one similar row from its page property without hiding the others", async () => {
  await pagesGraph([], { Target: "tine.hide-similar-near:: true" });
  const answer: SimilarPages = {
    name: "Target",
    items: [
      { name: "Copy", kind: "page", relation: "exact", score: 1 },
      { name: "Close", kind: "page", relation: "near", score: 0.82 },
      { name: "Topic", kind: "page", relation: "topic", score: 0.45 },
    ],
  };
  vi.spyOn(backend(), "similarPages" as never).mockResolvedValue(answer);
  const { host, dispose } = mountMain("Target");
  try {
    await vi.waitFor(() => expect(names(host, "[data-similar-pages='exact']")).toEqual(["Copy"]));
    expect(host.querySelector("[data-similar-pages='near']")).toBeNull();
    expect(names(host, "[data-similar-pages='topic']")).toEqual(["Topic"]);
    expect(host.querySelector(".similar-ignore-all")?.textContent).toBe("Ignore all (2)");
  } finally { dispose(); }
});

it("reacts immediately when a page hide-similar property changes", async () => {
  await pagesGraph();
  const answer: SimilarPages = {
    name: "Target",
    items: [
      { name: "Close", kind: "page", relation: "near", score: 0.82 },
    ],
  };
  const similar = vi.spyOn(backend(), "similarPages" as never).mockResolvedValue(answer);
  const { host, dispose } = mountMain("Target");
  try {
    await vi.waitFor(() => expect(names(host, "[data-similar-pages='near']")).toEqual(["Close"]));
    setPageProperty("Target", "tine.hide-similar-near", "true");
    await vi.waitFor(() => expect(host.querySelector("[data-similar-pages='near']")).toBeNull());
    setPageProperty("Target", "tine.hide-similar-near", null);
    await vi.waitFor(() => expect(names(host, "[data-similar-pages='near']")).toEqual(["Close"]));
    expect(similar).toHaveBeenCalledTimes(1);
  } finally { dispose(); }
});

it("hides a similar row from its global setting and restores it immediately", async () => {
  await pagesGraph();
  const answer: SimilarPages = {
    name: "Target",
    items: [
      { name: "Copy", kind: "page", relation: "exact", score: 1 },
      { name: "Close", kind: "page", relation: "near", score: 0.82 },
      { name: "Topic", kind: "page", relation: "topic", score: 0.45 },
    ],
  };
  const similar = vi.spyOn(backend(), "similarPages" as never).mockResolvedValue(answer);
  const { host, dispose } = mountMain("Target");
  try {
    await vi.waitFor(() => expect(names(host, "[data-similar-pages='exact']")).toEqual(["Copy"]));
    setSimilarRowVisible("exact", false);
    await vi.waitFor(() => expect(host.querySelector("[data-similar-pages='exact']")).toBeNull());
    expect(names(host, "[data-similar-pages='near']")).toEqual(["Close"]);
    expect(names(host, "[data-similar-pages='topic']")).toEqual(["Topic"]);
    expect(host.querySelector(".similar-ignore-all")?.textContent).toBe("Ignore all (2)");
    setSimilarRowVisible("exact", true);
    await vi.waitFor(() => expect(names(host, "[data-similar-pages='exact']")).toEqual(["Copy"]));
    expect(similar).toHaveBeenCalledTimes(1);
  } finally { dispose(); }
});

it("hides the whole similar area when page properties and settings disable every row", async () => {
  await pagesGraph([], { Target: "tine.hide-similar-near:: true" });
  const answer: SimilarPages = {
    name: "Target",
    items: [
      { name: "Copy", kind: "page", relation: "exact", score: 1 },
      { name: "Close", kind: "page", relation: "near", score: 0.82 },
      { name: "Topic", kind: "page", relation: "topic", score: 0.45 },
    ],
  };
  vi.spyOn(backend(), "similarPages" as never).mockResolvedValue(answer);
  const { host, dispose } = mountMain("Target");
  try {
    await vi.waitFor(() => expect(names(host, "[data-similar-pages='exact']")).toEqual(["Copy"]));
    setSimilarRowVisible("exact", false);
    setSimilarRowVisible("topic", false);
    await vi.waitFor(() => expect(host.querySelector(".page-similar")).toBeNull());
    expect(host.querySelector(".page-similar-footer")).toBeNull();
  } finally { dispose(); }
});