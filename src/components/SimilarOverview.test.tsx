// Whole-graph similar-pages dialog: clusters and topic pairs render as buttons
// that open the clicked page and close the dialog; empty graphs say so.
import { afterEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { SimilarOverview } from "./SimilarOverview";
import { closeSimilarOverview, openSimilarOverview, openSimilarOverviewMerge, openSimilarOverviewPair } from "../similarOverviewState";
import { backend } from "../backend";
import { resetTabsToJournals, route } from "../router";
import type { PageRead, SimilarOverview as Overview } from "../types";
import { ignoreSimilarPair, unignoreAllSimilarPairs } from "../similarIgnored";
import { setToasts, toasts } from "../toasts";

afterEach(() => {
  closeSimilarOverview();
  unignoreAllSimilarPairs();
  resetTabsToJournals();
  setToasts([]);
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function mount() {
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => <SimilarOverview />, host);
  return { host, dispose };
}

it("lists duplicate clusters and topic pairs, and opens the clicked page", async () => {
  const answer: Overview = {
    clusters: [
      { relation: "exact", score: 1, pages: [{ name: "Origin", kind: "page" }, { name: "Copy", kind: "page" }] },
      { relation: "near", score: 0.82, pages: [{ name: "A", kind: "page" }, { name: "B", kind: "page" }] },
    ],
    more_clusters: 2,
    topics: [{ a: { name: "Ownership", kind: "page" }, b: { name: "Borrowing", kind: "page" }, score: 0.45 }],
    more_topics: 1,
  };
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue(answer);
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(2));
    expect(host.querySelector("[data-similar-cluster='exact']")?.textContent).toContain("Origin");
    expect(host.querySelector("[data-similar-cluster='exact']")?.textContent).toContain("Copy");
    expect(host.querySelector("[data-similar-cluster='near']")?.textContent).toContain("82%");
    expect(host.querySelector("[data-similar-topic]")?.textContent).toContain("Ownership");
    expect(host.querySelector("[data-similar-topic]")?.textContent).toContain("Borrowing");
    expect(host.textContent).toContain("2 more not shown");
    expect(host.textContent).toContain("1 more not shown");
    const target = [...host.querySelectorAll<HTMLButtonElement>(".similar-overview-link")]
      .find((button) => button.textContent === "Borrowing")!;
    target.click();
    expect(route()).toMatchObject({ kind: "page", name: "Borrowing" });
    await vi.waitFor(() => expect(host.querySelector("[role='dialog']")).toBeNull());
  } finally { dispose(); }
});

it("sorts duplicate clusters and topic pairs without changing the active filter", async () => {
  const answer: Overview = {
    clusters: [
      { relation: "near", score: 0.75, pages: [{ name: "Zeta", kind: "page" }, { name: "Zeta 2", kind: "page" }, { name: "Zeta 3", kind: "page" }] },
      { relation: "exact", score: 1, pages: [{ name: "Middle", kind: "page" }, { name: "Middle Copy", kind: "page" }] },
      { relation: "near", score: 0.9, pages: [{ name: "Alpha", kind: "page" }, { name: "Alpha Copy", kind: "page" }] },
    ],
    more_clusters: 0,
    topics: [
      { a: { name: "Zed", kind: "page" }, b: { name: "Zed Two", kind: "page" }, score: 0.4 },
      { a: { name: "Beta", kind: "page" }, b: { name: "Beta Two", kind: "page" }, score: 0.8 },
    ],
    more_topics: 0,
  };
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue(answer);
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(3));
    const sort = host.querySelector<HTMLSelectElement>("[data-similar-sort]")!;
    expect(sort.getAttribute("aria-label")).toBe("Sort similar pages");
    const clusterNames = () => [...host.querySelectorAll("[data-similar-cluster] .similar-overview-pages")]
      .map((pages) => pages.textContent);
    const topicNames = () => [...host.querySelectorAll("[data-similar-topic]")]
      .map((row) => row.querySelectorAll(".similar-overview-link")[0]?.textContent);
    const choose = async (value: string) => {
      sort.value = value;
      sort.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    };

    expect(clusterNames()).toEqual(["ZetaZeta 2Zeta 3", "MiddleMiddle Copy", "AlphaAlpha Copy"]);
    expect(topicNames()).toEqual(["Zed", "Beta"]);

    await choose("score");
    await vi.waitFor(() => expect(clusterNames()).toEqual(["MiddleMiddle Copy", "AlphaAlpha Copy", "ZetaZeta 2Zeta 3"]));
    expect(topicNames()).toEqual(["Beta", "Zed"]);

    await choose("pages");
    await vi.waitFor(() => expect(clusterNames()).toEqual(["ZetaZeta 2Zeta 3", "MiddleMiddle Copy", "AlphaAlpha Copy"]));
    expect(topicNames()).toEqual(["Zed", "Beta"]);

    await choose("name");
    await vi.waitFor(() => expect(clusterNames()).toEqual(["AlphaAlpha Copy", "MiddleMiddle Copy", "ZetaZeta 2Zeta 3"]));
    expect(topicNames()).toEqual(["Beta", "Zed"]);

    await choose("default");
    await vi.waitFor(() => expect(clusterNames()).toEqual(["ZetaZeta 2Zeta 3", "MiddleMiddle Copy", "AlphaAlpha Copy"]));
    expect(topicNames()).toEqual(["Zed", "Beta"]);

    (host.querySelector("[data-similar-filter='twin']") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-sort]")).toBeNull());
    expect(host.querySelector("[data-similar-mergeable-filter]")).toBeNull();
  } finally { dispose(); }
});

it("filters to mergeable groups made of ordinary pages only", async () => {
  const answer: Overview = {
    clusters: [
      { relation: "exact", score: 1, pages: [{ name: "Page A", kind: "page" }, { name: "Page B", kind: "page" }] },
      { relation: "near", score: 0.8, pages: [{ name: "Journal A", kind: "journal" }, { name: "Page C", kind: "page" }] },
    ],
    more_clusters: 0,
    topics: [
      { a: { name: "Topic A", kind: "page" }, b: { name: "Topic B", kind: "page" }, score: 0.5 },
      { a: { name: "Journal T", kind: "journal" }, b: { name: "Other T", kind: "page" }, score: 0.4 },
    ],
    more_topics: 0,
  };
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue(answer);
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(2));
    expect(host.querySelectorAll("[data-similar-topic]")).toHaveLength(2);
    const toggle = host.querySelector<HTMLInputElement>("[data-similar-mergeable-filter]")!;
    expect(toggle.checked).toBe(false);
    toggle.click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(1));
    expect(host.querySelector("[data-similar-cluster]")?.textContent).toContain("Page A");
    expect(host.querySelectorAll("[data-similar-topic]")).toHaveLength(1);
    expect(host.querySelector("[data-similar-topic]")?.textContent).toContain("Topic A");
    expect(host.querySelector("[data-similar-ignore-filtered]")?.textContent).toBe("Ignore shown (2)");
    toggle.click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(2));
    expect(host.querySelectorAll("[data-similar-topic]")).toHaveLength(2);
  } finally { dispose(); }
});

it("updates relation filter counts for the active search and mergeable filter", async () => {
  const answer: Overview = {
    clusters: [
      { relation: "exact", score: 1, pages: [{ name: "Alpha", kind: "page" }, { name: "Beta", kind: "page" }] },
      { relation: "near", score: 0.8, pages: [{ name: "Gamma", kind: "page" }, { name: "Journal", kind: "journal" }] },
    ],
    more_clusters: 0,
    topics: [{ a: { name: "Topic A", kind: "page" }, b: { name: "Topic B", kind: "page" }, score: 0.5 }],
    more_topics: 0,
  };
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue(answer);
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-filter='all']")?.textContent).toContain("(3)"));
    const count = (id: string) => host.querySelector(`[data-similar-filter='${id}']`)?.textContent ?? "";
    expect(count("exact")).toContain("(1)");
    expect(count("near")).toContain("(1)");
    expect(count("topic")).toContain("(1)");
    const search = host.querySelector<HTMLInputElement>(".similar-overview-search")!;
    search.value = "alpha";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(count("all")).toContain("(1)"));
    expect(count("exact")).toContain("(1)");
    expect(count("near")).toContain("(0)");
    expect(count("topic")).toContain("(0)");
    search.value = "";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(count("all")).toContain("(3)"));
    host.querySelector<HTMLInputElement>("[data-similar-mergeable-filter]")!.click();
    await vi.waitFor(() => expect(count("all")).toContain("(2)"));
    expect(count("exact")).toContain("(1)");
    expect(count("near")).toContain("(0)");
    expect(count("topic")).toContain("(1)");
  } finally { dispose(); }
});

it("shows the first 8 pages of a large duplicate cluster and expands the rest", async () => {
  const pages = Array.from({ length: 12 }, (_, index) => ({ name: `Page ${index + 1}`, kind: "page" as const }));
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue({
    clusters: [{ relation: "near", score: 0.8, pages }],
    more_clusters: 0,
    topics: [],
    more_topics: 0,
  });
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster] .similar-overview-link")).toHaveLength(8));
    const toggle = host.querySelector<HTMLButtonElement>("[data-similar-cluster-pages-toggle]")!;
    expect(toggle.textContent).toBe("Show 4 more pages");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster] .similar-overview-link")).toHaveLength(12));
    expect(toggle.textContent).toBe("Show less");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    toggle.click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster] .similar-overview-link")).toHaveLength(8));
    expect(toggle.textContent).toBe("Show 4 more pages");
  } finally { dispose(); }
});

it("loads more duplicate clusters and topic pairs when requested", async () => {
  const baseCluster = (name: string, other: string) => ({
    relation: "exact" as const,
    score: 1,
    pages: [{ name, kind: "page" as const }, { name: other, kind: "page" as const }],
  });
  const baseTopic = (a: string, b: string) => ({
    a: { name: a, kind: "page" as const },
    b: { name: b, kind: "page" as const },
    score: 0.45,
  });
  const first: Overview = {
    clusters: [baseCluster("Origin", "Copy")],
    more_clusters: 1,
    topics: [baseTopic("Ownership", "Borrowing")],
    more_topics: 1,
  };
  const second: Overview = {
    clusters: [baseCluster("Origin", "Copy"), baseCluster("A", "B")],
    more_clusters: 0,
    topics: first.topics,
    more_topics: 1,
  };
  const third: Overview = {
    clusters: second.clusters,
    more_clusters: 0,
    topics: [baseTopic("Ownership", "Borrowing"), baseTopic("Soup", "Stew")],
    more_topics: 0,
  };
  const overview = vi.spyOn(backend(), "similarOverview" as never)
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(second)
    .mockResolvedValueOnce(third);
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(1));
    expect(host.textContent).toContain("1 more not shown");
    (host.querySelector("[data-similar-more-clusters]") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(2));
    expect(overview.mock.calls[1]).toEqual([{ maxClusters: 100, maxTopics: 50, ignoreBlank: true }]);
    (host.querySelector("[data-similar-more-topics]") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-topic]")).toHaveLength(2));
    expect(overview.mock.calls[2]).toEqual([{ maxClusters: 100, maxTopics: 100, ignoreBlank: true }]);
    expect(host.textContent).not.toContain("more not shown");
  } finally { dispose(); }
});

it("keeps load more available while filtering and finds matches loaded later", async () => {
  const baseCluster = (name: string, other: string) => ({
    relation: "exact" as const,
    score: 1,
    pages: [{ name, kind: "page" as const }, { name: other, kind: "page" as const }],
  });
  const first: Overview = {
    clusters: [baseCluster("Origin", "Copy")],
    more_clusters: 1,
    topics: [],
    more_topics: 0,
  };
  const second: Overview = {
    clusters: [baseCluster("Origin", "Copy"), baseCluster("Hidden", "Twin")],
    more_clusters: 0,
    topics: [],
    more_topics: 0,
  };
  const overview = vi.spyOn(backend(), "similarOverview" as never)
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(second);
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(1));
    const search = host.querySelector<HTMLInputElement>(".similar-overview-search")!;
    search.value = "hidden";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(host.textContent).toContain("No matches in the loaded rows."));
    expect(host.querySelector("[data-similar-unloaded-hint]")?.textContent).toContain("1 more result(s) are not loaded yet");
    expect(host.querySelector("[data-similar-more-clusters]")).toBeTruthy();
    (host.querySelector("[data-similar-more-clusters]") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(1));
    expect(overview.mock.calls[1]).toEqual([{ maxClusters: 100, maxTopics: 50, ignoreBlank: true }]);
    expect(host.textContent).toContain("Hidden");
    expect(host.querySelector("[data-similar-unloaded-hint]")).toBeNull();
  } finally { dispose(); }
});

it("ignores only the rows shown by the active filter with one undo", async () => {
  const answer: Overview = {
    clusters: [
      { relation: "exact", score: 1, pages: [{ name: "Origin", kind: "page" }, { name: "Copy", kind: "page" }] },
      { relation: "near", score: 0.82, pages: [{ name: "A", kind: "page" }, { name: "B", kind: "page" }] },
    ],
    more_clusters: 0,
    topics: [{ a: { name: "Ownership", kind: "page" }, b: { name: "Borrowing", kind: "page" }, score: 0.45 }],
    more_topics: 0,
  };
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue(answer);
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(2));
    expect(host.querySelector("[data-similar-ignore-filtered]")).toBeNull();
    (host.querySelector("[data-similar-filter='near']") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(1));
    expect(host.querySelectorAll("[data-similar-topic]")).toHaveLength(0);
    const ignoreShown = host.querySelector<HTMLButtonElement>("[data-similar-ignore-filtered]")!;
    expect(ignoreShown.textContent).toBe("Ignore shown (1)");
    ignoreShown.click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(0));
    expect(host.textContent).toContain("No rows match this filter.");
    const toast = toasts().find((entry) => entry.action)!;
    expect(toast.message).toBe("Ignored 1 similar-page links.");
    toast.action!.run();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(1));
    expect(host.textContent).toContain("A");
    expect(host.textContent).toContain("B");
  } finally { dispose(); }
});

it("shows an empty state when the graph has no similar pages", async () => {
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue({
    clusters: [], more_clusters: 0, topics: [], more_topics: 0,
  });
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.textContent).toContain("No similar pages found in this graph."));
  } finally { dispose(); }
});

it("ignores clusters and topic pairs, shows the ignored list and restores them", async () => {
  const answer: Overview = {
    clusters: [
      { relation: "exact", score: 1, pages: [{ name: "Origin", kind: "page" }, { name: "Copy", kind: "page" }] },
      { relation: "near", score: 0.82, pages: [{ name: "A", kind: "page" }, { name: "B", kind: "page" }] },
    ],
    more_clusters: 0,
    topics: [{ a: { name: "Ownership", kind: "page" }, b: { name: "Borrowing", kind: "page" }, score: 0.45 }],
    more_topics: 0,
  };
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue(answer);
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(2));
    expect(host.querySelector("[data-similar-ignored]")).toBeNull();
    (host.querySelector("[data-similar-cluster='exact'] .similar-overview-ignore") as HTMLElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-cluster='exact']")).toBeNull());
    expect(host.querySelector("[data-similar-cluster='near']")).toBeTruthy();
    expect(host.querySelector("[data-similar-topic]")).toBeTruthy();
    expect(host.querySelector("[data-similar-ignored]")?.textContent).toContain("Ignored pairs (1)");
    expect(host.querySelector(".similar-overview-ignored-row")?.textContent).toContain("Origin");
    expect(host.querySelector(".similar-overview-ignored-row")?.textContent).toContain("Copy");

    (host.querySelector("[data-similar-topic] .similar-overview-ignore") as HTMLElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-topic]")).toBeNull());
    (host.querySelector("[data-similar-cluster='near'] .similar-overview-ignore") as HTMLElement).click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(0));
    expect(host.textContent).toContain("All found similarities are currently ignored.");
    expect(host.querySelector("[data-similar-ignored]")?.textContent).toContain("Ignored pairs (3)");
    const saved = JSON.parse(localStorage.getItem("tine.similarIgnored")!);
    expect(Object.values(saved)[0]).toHaveLength(3);

    const originRow = [...host.querySelectorAll(".similar-overview-ignored-row")]
      .find((row) => row.textContent?.includes("Origin"))!;
    (originRow.querySelector(".similar-overview-unignore") as HTMLElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-cluster='exact']")).toBeTruthy());
    expect(host.querySelectorAll(".similar-overview-ignored-row")).toHaveLength(2);
    (host.querySelector(".similar-overview-unignore-all") as HTMLElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-ignored]")).toBeNull());
    expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(2);
    expect(host.querySelector("[data-similar-topic]")).toBeTruthy();
  } finally { dispose(); }
});

it("offers one-click undo after restoring a single ignored pair", async () => {
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue({
    clusters: [], more_clusters: 0, topics: [], more_topics: 0,
  });
  ignoreSimilarPair({ name: "Origin", kind: "page" }, { name: "Copy", kind: "page" });
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-overview-ignored-row")).toHaveLength(1));
    (host.querySelector(".similar-overview-unignore") as HTMLElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-ignored]")).toBeNull());
    const toast = toasts().find((entry) => entry.action)!;
    expect(toast.message).toBe("Restored ignored pair: Origin ↔ Copy");
    toast.action!.run();
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-overview-ignored-row")).toHaveLength(1));
    expect(host.querySelector(".similar-overview-ignored-row")?.textContent).toContain("Origin");
  } finally { dispose(); }
});

it("opens a page by clicking its name in the ignored pairs list", async () => {
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue({
    clusters: [], more_clusters: 0, topics: [], more_topics: 0,
  });
  ignoreSimilarPair({ name: "Ignored Origin", kind: "page" }, { name: "Ignored Copy", kind: "page" });
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-overview-ignored-row")).toHaveLength(1));
    (host.querySelector(".similar-overview-ignored-open") as HTMLButtonElement).click();
    expect(route()).toMatchObject({ kind: "page", name: "Ignored Origin" });
    await vi.waitFor(() => expect(host.querySelector("[role='dialog']")).toBeNull());
  } finally { dispose(); }
});

it("shows 20 ignored pairs at first and restores all with undo", async () => {
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue({
    clusters: [], more_clusters: 0, topics: [], more_topics: 0,
  });
  for (let i = 0; i < 21; i++) {
    ignoreSimilarPair({ name: `Page ${i}`, kind: "page" }, { name: `Copy ${i}`, kind: "page" });
  }
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-overview-ignored-row")).toHaveLength(20));
    expect(host.querySelector("[data-similar-ignored]")?.textContent).toContain("Ignored pairs (21)");
    const toggle = host.querySelector<HTMLButtonElement>("[data-similar-ignored-toggle]")!;
    expect(toggle.textContent).toBe("Show remaining 1");
    toggle.click();
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-overview-ignored-row")).toHaveLength(21));
    expect(toggle.textContent).toBe("Show less");
    toggle.click();
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-overview-ignored-row")).toHaveLength(20));

    const search = host.querySelector<HTMLInputElement>(".similar-overview-ignored-search")!;
    expect(search.placeholder).toBe("Search ignored pairs");
    search.value = "Copy 20";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-overview-ignored-row")).toHaveLength(1));
    expect(host.querySelector(".similar-overview-ignored-row")?.textContent).toContain("Page 20");
    expect(host.querySelector("[data-similar-ignored-toggle]")).toBeNull();
    search.value = "missing";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-overview-ignored-row")).toHaveLength(0));
    expect(host.textContent).toContain("No ignored pairs match this search.");
    search.value = "";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-overview-ignored-row")).toHaveLength(20));
    expect(host.querySelector("[data-similar-ignored-toggle]")?.textContent).toBe("Show remaining 1");

    expect(host.querySelector(".similar-overview-unignore-all")?.textContent).toBe("Restore all (21)");
    (host.querySelector(".similar-overview-unignore-all") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-ignored]")).toBeNull());
    const toast = toasts().find((entry) => entry.action)!;
    expect(toast.message).toBe("Restored 21 ignored pairs.");
    toast.action!.run();
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-overview-ignored-row")).toHaveLength(20));
    expect(host.querySelector("[data-similar-ignored]")?.textContent).toContain("Ignored pairs (21)");
  } finally { dispose(); }
});

it("restores only ignored pairs matching the search and supports undo", async () => {
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue({
    clusters: [], more_clusters: 0, topics: [], more_topics: 0,
  });
  for (let i = 0; i < 3; i++) {
    ignoreSimilarPair({ name: `Match ${i}`, kind: "page" }, { name: `Other ${i}`, kind: "page" });
  }
  for (let i = 0; i < 18; i++) {
    ignoreSimilarPair({ name: `Keep ${i}`, kind: "page" }, { name: `Other ${i}`, kind: "page" });
  }
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-overview-ignored-row")).toHaveLength(20));
    expect(host.querySelector("[data-similar-unignore-shown]")).toBeNull();
    const search = host.querySelector<HTMLInputElement>(".similar-overview-ignored-search")!;
    search.value = "Match";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(host.querySelectorAll(".similar-overview-ignored-row")).toHaveLength(3));
    const restoreShown = host.querySelector<HTMLButtonElement>("[data-similar-unignore-shown]")!;
    expect(restoreShown.textContent).toBe("Restore shown (3)");
    expect(host.querySelector("[data-similar-unignore-shown] + .similar-overview-unignore-all")?.textContent).toBe("Restore all (21)");
    restoreShown.click();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-ignored]")?.textContent).toContain("Ignored pairs (18)"));
    expect(host.querySelectorAll(".similar-overview-ignored-row")).toHaveLength(18);
    expect(host.querySelector("[data-similar-unignore-shown]")).toBeNull();
    const saved = JSON.parse(localStorage.getItem("tine.similarIgnored")!);
    const rows = Object.values(saved)[0] as { a: { name: string }; b: { name: string } }[];
    expect(rows).toHaveLength(18);
    expect(rows.some((row) => row.a.name.startsWith("Match") || row.b.name.startsWith("Match"))).toBe(false);
    const toast = toasts().find((entry) => entry.action)!;
    expect(toast.message).toBe("Restored 3 ignored pairs.");
    toast.action!.run();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-ignored]")?.textContent).toContain("Ignored pairs (21)"));
    expect(host.querySelectorAll(".similar-overview-ignored-row")).toHaveLength(20);
    expect(host.querySelector<HTMLInputElement>(".similar-overview-ignored-search")?.value).toBe("");
  } finally { dispose(); }
});

it("offers one-click undo after ignoring a cluster or a topic pair", async () => {
  const answer: Overview = {
    clusters: [{
      relation: "exact", score: 1,
      pages: [{ name: "Origin", kind: "page" }, { name: "Copy", kind: "page" }, { name: "Copy2", kind: "page" }],
    }],
    more_clusters: 0,
    topics: [{ a: { name: "Ownership", kind: "page" }, b: { name: "Borrowing", kind: "page" }, score: 0.45 }],
    more_topics: 0,
  };
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue(answer);
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(1));
    (host.querySelector("[data-similar-cluster='exact'] .similar-overview-ignore") as HTMLElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-cluster]")).toBeNull());
    const clusterToast = toasts().find((toast) => toast.action)!;
    expect(clusterToast.message).toContain("Ignored 3 similar-page links.");
    clusterToast.action!.run();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(1));

    (host.querySelector("[data-similar-topic] .similar-overview-ignore") as HTMLElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-topic]")).toBeNull());
    const pairToast = [...toasts()].reverse().find((toast) => toast.action)!;
    expect(pairToast.message).toContain("Ignored similarity with Borrowing.");
    pairToast.action!.run();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-topic]")).toBeTruthy());
  } finally { dispose(); }
});

it("filters rows by relation and page name and says when nothing matches", async () => {
  const answer: Overview = {
    clusters: [
      { relation: "exact", score: 1, pages: [{ name: "Origin", kind: "page" }, { name: "Copy", kind: "page" }] },
      { relation: "near", score: 0.82, pages: [{ name: "A", kind: "page" }, { name: "B", kind: "page" }] },
    ],
    more_clusters: 2,
    topics: [{ a: { name: "Ownership", kind: "page" }, b: { name: "Borrowing", kind: "page" }, score: 0.45 }],
    more_topics: 0,
  };
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue(answer);
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(2));
    expect(host.querySelector("[data-similar-filter='all']")?.textContent).toContain("(3)");
    expect(host.querySelector("[data-similar-filter='exact']")?.textContent).toContain("(1)");
    expect(host.querySelector("[data-similar-filter='topic']")?.textContent).toContain("(1)");

    (host.querySelector("[data-similar-filter='exact']") as HTMLElement).click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(1));
    expect(host.querySelector("[data-similar-cluster='exact']")).toBeTruthy();
    expect(host.querySelector("[data-similar-topic]")).toBeNull();
    expect(host.textContent).toContain("2 more not shown");
    expect(host.querySelector("[data-similar-more-clusters]")).toBeTruthy();
    expect(host.querySelector("[data-similar-filter='exact']")?.getAttribute("aria-pressed")).toBe("true");

    const search = host.querySelector<HTMLInputElement>(".similar-overview-search")!;
    search.value = "zzz";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(host.textContent).toContain("No matches in the loaded rows."));
    expect(host.textContent).not.toContain("No rows match this filter.");
    expect(host.textContent).toContain("Search and filters cover loaded rows only; 2 more result(s) are not loaded yet.");
    expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(0);

    search.value = "origin";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(1));

    search.value = "";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    (host.querySelector("[data-similar-filter='topic']") as HTMLElement).click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-topic]")).toHaveLength(1));
    expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(0);

    search.value = "owner";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-topic]")).toHaveLength(1));
    search.value = "missing";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(host.textContent).toContain("No rows match this filter."));
    expect(host.querySelector("[data-similar-more-clusters]")).toBeNull();

    (host.querySelector("[data-similar-clear-filters]") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(2));
    expect(host.querySelectorAll("[data-similar-topic]")).toHaveLength(1);
    expect(search.value).toBe("");
    expect(host.querySelector("[data-similar-filter='all']")?.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector("[data-similar-clear-filters]")).toBeNull();
  } finally { dispose(); }
});

it("opens the overview prefilled with the current page name and can clear back to all rows", async () => {
  const answer: Overview = {
    clusters: [
      { relation: "exact", score: 1, pages: [{ name: "Origin", kind: "page" }, { name: "Copy", kind: "page" }] },
      { relation: "near", score: 0.82, pages: [{ name: "A", kind: "page" }, { name: "B", kind: "page" }] },
    ],
    more_clusters: 0,
    topics: [{ a: { name: "Ownership", kind: "page" }, b: { name: "Borrowing", kind: "page" }, score: 0.45 }],
    more_topics: 0,
  };
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue(answer);
  const { host, dispose } = mount();
  try {
    openSimilarOverview("Origin");
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(1));
    const search = host.querySelector<HTMLInputElement>(".similar-overview-search")!;
    expect(search.value).toBe("Origin");
    expect(host.textContent).toContain("Copy");
    expect(host.textContent).not.toContain("Ownership");
    expect(host.querySelector("[data-similar-clear-filters]")).toBeTruthy();
    (host.querySelector("[data-similar-clear-filters]") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-similar-cluster]")).toHaveLength(2));
    expect(host.querySelectorAll("[data-similar-topic]")).toHaveLength(1);
    expect(search.value).toBe("");
  } finally { dispose(); }
});

const pageRead = (name: string, lines: string[]): PageRead => ({
  id: `pages/${name}.md`, name, title: name, kind: "page", pre_block: null,
  blocks: lines.map((raw, i) => ({ id: `${name}-${i}`, raw, collapsed: false, children: [] })),
});

it("compares blocks with identical runs folded, highlights differences and switches pages", async () => {
  const answer: Overview = {
    clusters: [{
      relation: "near", score: 0.9,
      pages: [{ name: "Origin", kind: "page" }, { name: "Copy", kind: "page" }, { name: "Close", kind: "page" }],
    }],
    more_clusters: 0, topics: [], more_topics: 0,
  };
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue(answer);
  const pages: Record<string, PageRead> = {
    Origin: pageRead("Origin", ["shared one", "old line", "shared two"]),
    Copy: pageRead("Copy", ["shared one", "new line", "shared two"]),
    Close: pageRead("Close", ["shared one", "brand new", "shared two", "extra"]),
  };
  const getPage = vi.spyOn(backend(), "getPage").mockImplementation(async (name) => pages[name] ?? null);
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelector(".similar-overview-compare")).toBeTruthy());
    (host.querySelector(".similar-overview-compare") as HTMLElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-compare-row='changed']")).toBeTruthy());
    expect(host.textContent).toContain("Compare pages");
    expect(host.textContent).toContain("1 differing blocks · 2 identical blocks");
    expect(host.querySelector("[data-compare-duplicate-summary]")?.textContent)
      .toContain("Recognized duplicates: 2 duplicate blocks");
    expect(host.querySelector("[data-compare-duplicate-summary]")?.textContent)
      .toContain("1 blocks contain duplicated content");
    expect(host.querySelectorAll("[data-compare-duplicate-fragment]").length).toBe(2);
    expect(host.querySelectorAll("[data-compare-duplicate-kind='partial']").length).toBe(2);
    expect(host.querySelectorAll("[data-compare-duplicate-kind='block']").length).toBe(2);
    expect(host.querySelectorAll("[data-compare-row='changed']")).toHaveLength(1);
    expect(host.querySelector("[data-compare-row='changed']")?.textContent).toContain("old line");
    expect(host.querySelector("[data-compare-row='changed']")?.textContent).toContain("new line");
    expect(host.querySelector("[data-compare-row='changed']")?.textContent).toContain("Changed");
    // Identical runs are folded by default: no same rows are visible.
    expect(host.querySelectorAll("[data-compare-row='same']")).toHaveLength(0);
    expect(host.querySelectorAll("[data-compare-same]")).toHaveLength(2);
    expect(host.querySelector("[data-compare-same]")?.textContent).toContain("1 identical blocks folded");
    const diffOnly = host.querySelector<HTMLButtonElement>("[data-compare-diff-only]")!;
    expect(diffOnly.textContent).toBe("Differences only");
    expect(diffOnly.getAttribute("aria-pressed")).toBe("false");
    diffOnly.click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-compare-same]")).toHaveLength(0));
    expect(diffOnly.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelectorAll("[data-compare-row='changed']")).toHaveLength(1);
    diffOnly.click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-compare-same]")).toHaveLength(2));
    (host.querySelector(".similar-compare-fold-toggle") as HTMLElement).click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-compare-row='same']")).toHaveLength(1));
    expect(host.querySelector("[data-compare-row='same']")?.textContent).toContain("shared one");
    diffOnly.click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-compare-row='same']")).toHaveLength(0));
    expect(diffOnly.getAttribute("aria-pressed")).toBe("true");
    // Step through differences; the current row is highlighted and counted.
    const nextDiff = host.querySelector<HTMLButtonElement>("[data-compare-next-diff]")!;
    const prevDiff = host.querySelector<HTMLButtonElement>("[data-compare-prev-diff]")!;
    expect(host.querySelector("[data-compare-diff-position]")).toBeNull();
    nextDiff.click();
    await vi.waitFor(() => expect(host.querySelector("[data-compare-row='changed']")?.getAttribute("data-compare-active")).toBe("true"));
    expect(host.querySelector("[data-compare-diff-position]")?.textContent).toBe("1 / 1");
    prevDiff.click();
    await vi.waitFor(() => expect(host.querySelector("[data-compare-diff-position]")?.textContent).toBe("1 / 1"));
    // Pick another page on the right from the cluster candidate list.
    const right = host.querySelectorAll<HTMLSelectElement>(".similar-compare-select")[1];
    right.value = "page\0Close";
    right.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(getPage).toHaveBeenCalledWith("Close", "page"));
    await vi.waitFor(() => expect(host.textContent).toContain("2 differing blocks · 2 identical blocks"));
    expect(host.querySelectorAll("[data-compare-row='added']")).toHaveLength(1);
    expect(host.querySelector("[data-compare-row='added']")?.textContent).toContain("extra");
    // A new pair starts with identical runs folded and differences-only off.
    expect(host.querySelectorAll("[data-compare-row='same']")).toHaveLength(0);
    expect(host.querySelectorAll("[data-compare-same]")).toHaveLength(2);
    expect(host.querySelector("[data-compare-diff-only]")?.getAttribute("aria-pressed")).toBe("false");
    expect(host.querySelector("[data-compare-active]")).toBeNull();
    expect(host.querySelector("[data-compare-diff-position]")).toBeNull();
    const nextTwo = host.querySelector<HTMLButtonElement>("[data-compare-next-diff]")!;
    const prevTwo = host.querySelector<HTMLButtonElement>("[data-compare-prev-diff]")!;
    nextTwo.click();
    await vi.waitFor(() => expect(host.querySelector("[data-compare-row='changed']")?.getAttribute("data-compare-active")).toBe("true"));
    expect(host.querySelector("[data-compare-diff-position]")?.textContent).toBe("1 / 2");
    nextTwo.click();
    await vi.waitFor(() => expect(host.querySelector("[data-compare-row='added']")?.getAttribute("data-compare-active")).toBe("true"));
    expect(host.querySelector("[data-compare-row='changed']")?.getAttribute("data-compare-active")).toBeNull();
    expect(host.querySelector("[data-compare-diff-position]")?.textContent).toBe("2 / 2");
    nextTwo.click();
    await vi.waitFor(() => expect(host.querySelector("[data-compare-row='changed']")?.getAttribute("data-compare-active")).toBe("true"));
    expect(host.querySelector("[data-compare-diff-position]")?.textContent).toBe("1 / 2");
    prevTwo.click();
    await vi.waitFor(() => expect(host.querySelector("[data-compare-row='added']")?.getAttribute("data-compare-active")).toBe("true"));
    expect(host.querySelector("[data-compare-diff-position]")?.textContent).toBe("2 / 2");
    (host.querySelector(".similar-overview-back") as HTMLElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-cluster]")).toBeTruthy());
    expect(host.querySelector("[data-compare-row]")).toBeNull();
  } finally { dispose(); }
});

it("opens the merge preview directly from a page-header merge action", async () => {
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue({
    clusters: [], more_clusters: 0, topics: [], more_topics: 0,
  });
  const pages: Record<string, PageRead> = {
    Origin: pageRead("Origin", ["old line"]),
    Close: pageRead("Close", ["new line"]),
  };
  vi.spyOn(backend(), "getPage").mockImplementation(async (name) => pages[name] ?? null);
  const { host, dispose } = mount();
  try {
    openSimilarOverviewMerge({ name: "Origin", kind: "page" }, { name: "Close", kind: "page" });
    await vi.waitFor(() => expect(host.querySelector("[data-merge-preview]")).toBeTruthy());
    expect(host.textContent).toContain("Merge pages");
    const selects = host.querySelectorAll<HTMLSelectElement>(".similar-compare-select");
    expect(selects[0].value).toBe("page\0Origin");
    expect(selects[1].value).toBe("page\0Close");
  } finally { dispose(); }
});

it("opens directly on the pair requested from a page-header compare action", async () => {
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue({
    clusters: [], more_clusters: 0, topics: [], more_topics: 0,
  });
  const pages: Record<string, PageRead> = {
    Origin: pageRead("Origin", ["old line"]),
    Close: pageRead("Close", ["new line"]),
  };
  vi.spyOn(backend(), "getPage").mockImplementation(async (name) => pages[name] ?? null);
  const { host, dispose } = mount();
  try {
    openSimilarOverviewPair({ name: "Origin", kind: "page" }, { name: "Close", kind: "page" });
    await vi.waitFor(() => expect(host.querySelector("[data-compare-row='changed']")).toBeTruthy());
    expect(host.textContent).toContain("Compare pages");
    const selects = host.querySelectorAll<HTMLSelectElement>(".similar-compare-select");
    expect(selects[0].value).toBe("page\0Origin");
    expect(selects[1].value).toBe("page\0Close");
  } finally { dispose(); }
});

it("renders large comparisons progressively and skips the overview scan when opened directly", async () => {
  const overviewSpy = vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue({
    clusters: [], more_clusters: 0, topics: [], more_topics: 0,
  });
  const leftLines = Array.from({ length: 150 }, (_, i) => `old line ${i} keeps its own wording`);
  const rightLines = Array.from({ length: 150 }, (_, i) => `new line ${i} uses other wording`);
  const pages: Record<string, PageRead> = {
    Origin: pageRead("Origin", leftLines),
    Close: pageRead("Close", rightLines),
  };
  vi.spyOn(backend(), "getPage").mockImplementation(async (name) => pages[name] ?? null);
  const { host, dispose } = mount();
  try {
    openSimilarOverviewPair({ name: "Origin", kind: "page" }, { name: "Close", kind: "page" });
    await vi.waitFor(() => expect(host.querySelectorAll("[data-compare-row='changed']")).toHaveLength(100));
    expect(overviewSpy).not.toHaveBeenCalled();
    const more = host.querySelector<HTMLButtonElement>("[data-compare-show-more]");
    expect(more?.textContent).toContain("50");
    more!.click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-compare-row='changed']")).toHaveLength(150));
    expect(host.querySelector("[data-compare-show-more]")).toBeNull();
  } finally { dispose(); }
});