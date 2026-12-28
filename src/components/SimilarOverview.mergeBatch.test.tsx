// Batch merge of every page in a duplicate cluster into the chosen kept page.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import type { Mock } from "vitest";
import type { PageRead, SimilarOverview as Overview } from "../types";
import { backend } from "../backend";
import { resetTabsToJournals, route } from "../router";
import { closeSimilarOverview, openSimilarOverview } from "../similarOverviewState";
import { SimilarOverview } from "./SimilarOverview";
import { unignoreAllSimilarPairs } from "../similarIgnored";
import { setToasts, toasts } from "../toasts";

const renameOrMergePage = vi.hoisted(() => vi.fn());
const renameOutcomeMessage = vi.hoisted(() => vi.fn());
vi.mock("../graph", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../graph")>()),
  renameOrMergePage,
  renameOutcomeMessage,
}));

const pageRead = (name: string, lines: string[]): PageRead => ({
  id: `pages/${name}.md`, name, title: name, kind: "page", pre_block: null,
  blocks: lines.map((raw, index) => ({ id: `${name}-${index}`, raw, collapsed: false, children: [] })),
});

const overview: Overview = {
  clusters: [{
    relation: "exact",
    score: 1,
    pages: [
      { name: "Keep", kind: "page" },
      { name: "Source", kind: "page" },
      { name: "Third", kind: "page" },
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
  renameOrMergePage.mockReset();
  renameOutcomeMessage.mockReset().mockReturnValue(null);
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue(overview);
  vi.spyOn(backend(), "getPage").mockImplementation(async (name) => pageRead(name, [name]));
});

afterEach(() => {
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  closeSimilarOverview();
  unignoreAllSimilarPairs();
  resetTabsToJournals();
  setToasts([]);
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("merges every remaining page in a cluster into the kept page", async () => {
  renameOrMergePage.mockResolvedValue("merged");
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelector(".similar-overview-merge")).toBeTruthy());
    (host.querySelector(".similar-overview-merge") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-merge-all]")).toBeTruthy());
    (host.querySelector("[data-merge-all]") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(renameOrMergePage).toHaveBeenCalledTimes(2));
    expect(renameOrMergePage.mock.calls).toEqual([
      ["Source", "Keep", { name: "Source", pageKind: "page", path: "pages/Source.md" }, expect.any(Function), undefined, true],
      ["Third", "Keep", { name: "Third", pageKind: "page", path: "pages/Third.md" }, expect.any(Function), undefined, true],
    ]);
    await vi.waitFor(() => expect(route()).toMatchObject({ kind: "page", name: "Keep" }));
    expect(host.querySelector("[role='dialog']")).toBeNull();
    expect(toasts().some((toast) => toast.kind === "success" && toast.message.includes("Merged 2 pages into Keep"))).toBe(true);
  } finally { dispose(); }
});

it("merges every page in the displayed filtered duplicate groups after confirmation", async () => {
  const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  renameOrMergePage.mockResolvedValue("merged");
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelector(".similar-overview-merge")).toBeTruthy());
    expect(host.querySelector("[data-similar-merge-shown]")).toBeNull();
    (host.querySelector("[data-similar-filter='exact']") as HTMLButtonElement).click();
    const mergeShown = await vi.waitFor(() => {
      const button = host.querySelector<HTMLButtonElement>("[data-similar-merge-shown]");
      expect(button).toBeTruthy();
      return button!;
    });
    expect(mergeShown.textContent).toBe("Merge shown groups (1)");
    mergeShown.click();
    await vi.waitFor(() => expect(renameOrMergePage).toHaveBeenCalledTimes(2));
    expect(confirm).toHaveBeenCalledWith(
      expect.stringContaining("Merge the 1 shown duplicate groups"),
      expect.objectContaining({ okLabel: "Merge shown" }),
    );
    expect(renameOrMergePage.mock.calls).toEqual([
      ["Source", "Keep", { name: "Source", pageKind: "page", path: "pages/Source.md" }, expect.any(Function), undefined, true],
      ["Third", "Keep", { name: "Third", pageKind: "page", path: "pages/Third.md" }, expect.any(Function), undefined, true],
    ]);
    await vi.waitFor(() => expect(toasts().some((toast) =>
      toast.kind === "success"
      && toast.message === "Merged 2 pages into the kept pages of the shown duplicate groups.")).toBe(true));
  } finally { dispose(); }
});

it("does not merge displayed groups when the confirmation is cancelled", async () => {
  vi.spyOn(backend(), "confirm").mockResolvedValue(false);
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelector(".similar-overview-merge")).toBeTruthy());
    (host.querySelector("[data-similar-filter='exact']") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-merge-shown]")).toBeTruthy());
    (host.querySelector("[data-similar-merge-shown]") as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(renameOrMergePage).not.toHaveBeenCalled();
  } finally { dispose(); }
});

it("keeps completed merges, navigates to the kept page and reports a later failure", async () => {
  const rename = renameOrMergePage as Mock;
  rename.mockResolvedValueOnce("merged").mockRejectedValueOnce(new Error("disk busy"));
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelector(".similar-overview-merge")).toBeTruthy());
    (host.querySelector(".similar-overview-merge") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-merge-all]")).toBeTruthy());
    (host.querySelector("[data-merge-all]") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(rename).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(route()).toMatchObject({ kind: "page", name: "Keep" }));
    const warnings = toasts().filter((toast) => toast.kind === "error");
    expect(warnings.some((toast) => toast.message.includes("Merge failed for Third: Error: disk busy"))).toBe(true);
    expect(toasts().some((toast) => toast.kind === "success" && toast.message.includes("Merged 1 page into Keep"))).toBe(true);
  } finally { dispose(); }
});