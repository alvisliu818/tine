// Whole-graph similar-pages dialog: clusters and topic pairs render as buttons
// that open the clicked page and close the dialog; empty graphs say so.
import { afterEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { SimilarOverview } from "./SimilarOverview";
import { closeSimilarOverview, openSimilarOverview } from "../similarOverviewState";
import { backend } from "../backend";
import { resetTabsToJournals, route } from "../router";
import type { SimilarOverview as Overview } from "../types";

afterEach(() => {
  closeSimilarOverview();
  resetTabsToJournals();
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