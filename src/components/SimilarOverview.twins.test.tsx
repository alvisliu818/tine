// Same-name physical page files: preview both copies, detect identical vs
// different contents, and delete the unwanted twin at the exact file revision.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import type { PageEntry, PageRead, SimilarOverview as Overview } from "../types";
import { backend } from "../backend";
import { closeSimilarOverview, openSimilarOverview } from "../similarOverviewState";
import { setToasts, toasts } from "../toasts";

const twinState = vi.hoisted(() => ({
  entries: [] as PageEntry[],
  refresh: vi.fn(async () => {}),
}));
vi.mock("../pageIndex", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pageIndex")>()),
  allPages: () => twinState.entries,
  refreshPageIndex: twinState.refresh,
}));

import { SimilarOverview } from "./SimilarOverview";

const emptyOverview: Overview = { clusters: [], more_clusters: 0, topics: [], more_topics: 0 };
const twins: PageEntry[] = [
  { name: "Alpha", kind: "page", date_key: null, path: "pages/Alpha.md" },
  { name: "Alpha", kind: "page", date_key: null, path: "pages/pages/Alpha.md" },
  { name: "Beta", kind: "page", date_key: null, path: "pages/Beta.md" },
];
const pageRead = (path: string, raw: string, rev: string): PageRead => ({
  id: path,
  name: "Alpha",
  kind: "page",
  title: "Alpha",
  pre_block: null,
  rev,
  blocks: [{ id: `${path}-b0`, raw, children: [], collapsed: false }],
});

function mount() {
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => <SimilarOverview />, host);
  return { host, dispose };
}

beforeEach(() => {
  Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {}, configurable: true });
  twinState.entries = twins;
  twinState.refresh.mockClear();
  vi.spyOn(backend(), "similarOverview" as never).mockResolvedValue(emptyOverview);
  vi.spyOn(backend(), "pageDeleteUnloadedFile" as never).mockResolvedValue("applied" as never);
  vi.spyOn(backend(), "getPageByPath").mockImplementation(async (path) =>
    path === "pages/Alpha.md"
      ? pageRead(path, "- same alpha", "rev-a")
      : path === "pages/pages/Alpha.md"
        ? pageRead(path, "- same alpha", "rev-b")
        : null);
});

afterEach(() => {
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  closeSimilarOverview();
  setToasts([]);
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("lists same-name page files and cleans an identical twin at its read revision", async () => {
  const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-filter='twin']")?.textContent).toContain("Same-name files (1)"));
    (host.querySelector("[data-similar-filter='twin']") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-twin-group]")).toHaveLength(1));
    (host.querySelector("[data-twin-preview]") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-twin-file]")).toHaveLength(2));
    await vi.waitFor(() => expect(host.querySelector("[data-twin-equality='same']")?.textContent).toBe("Identical content"));
    expect(host.querySelector("[data-twin-group]")?.textContent).toContain("2 files");
    const keepPage = host.querySelector<HTMLButtonElement>("[data-twin-file='pages/pages/Alpha.md'] [data-twin-keep]")!;
    keepPage.click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0]?.[0]).toContain("pages/pages/Alpha.md");
    expect(confirm.mock.calls[0]?.[0]).toContain("1 identical same-name files");
    await vi.waitFor(() => expect(backend().pageDeleteUnloadedFile).toHaveBeenCalledWith("pages/Alpha.md", "rev-a"));
    await vi.waitFor(() => expect(toasts().some((toast) =>
      toast.kind === "success" && toast.message.includes("moved 1 same-name files"))).toBe(true));
    expect(twinState.refresh).toHaveBeenCalled();
  } finally { dispose(); }
});

it("warns in the confirmation when the same-name files have different contents", async () => {
  vi.spyOn(backend(), "getPageByPath").mockImplementation(async (path) =>
    path === "pages/Alpha.md"
      ? pageRead(path, "- alpha one", "rev-a")
      : path === "pages/pages/Alpha.md"
        ? pageRead(path, "- alpha two", "rev-b")
        : null);
  const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-filter='twin']")).toBeTruthy());
    (host.querySelector("[data-similar-filter='twin']") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-twin-preview]")).toBeTruthy());
    (host.querySelector("[data-twin-preview]") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-twin-equality='different']")?.textContent).toBe("Different content"));
    (host.querySelector("[data-twin-file='pages/Alpha.md'] [data-twin-keep]") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0]?.[0]).toContain("contents differ");
    expect(backend().pageDeleteUnloadedFile).toHaveBeenCalledWith("pages/pages/Alpha.md", "rev-b");
  } finally { dispose(); }
});

it("does not delete when the confirmation is cancelled", async () => {
  const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(false);
  const { host, dispose } = mount();
  try {
    openSimilarOverview();
    await vi.waitFor(() => expect(host.querySelector("[data-similar-filter='twin']")).toBeTruthy());
    (host.querySelector("[data-similar-filter='twin']") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelector("[data-twin-preview]")).toBeTruthy());
    (host.querySelector("[data-twin-preview]") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-twin-file]")).toHaveLength(2));
    (host.querySelector("[data-twin-file='pages/Alpha.md'] [data-twin-keep]") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(backend().pageDeleteUnloadedFile).not.toHaveBeenCalled();
    expect(twinState.refresh).not.toHaveBeenCalled();
  } finally { dispose(); }
});