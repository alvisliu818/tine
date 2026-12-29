// Merge panel: previews appended blocks, flags duplicates, allows swapping and
// only calls onConfirm with the loaded page paths after explicit confirmation.
import { afterEach, expect, it, vi } from "vitest";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { SimilarMerge, type SimilarMergeChoice, type SimilarMergeProgress, type SimilarMergeTarget } from "./SimilarMerge";
import { backend } from "../backend";
import type { PageRead, SimilarPageRef } from "../types";

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const pageRead = (name: string, lines: string[]): PageRead => ({
  id: `pages/${name}.md`, name, title: name, kind: "page", pre_block: null,
  blocks: lines.map((raw, i) => ({ id: `${name}-${i}`, raw, collapsed: false, children: [] })),
});

const candidates: SimilarPageRef[] = [
  { name: "Keep", kind: "page" },
  { name: "Source", kind: "page" },
  { name: "Third", kind: "page" },
];

function mount(options: {
  confirming?: boolean;
  error?: string | null;
  onConfirm?: (target: SimilarMergeTarget) => void;
  onConfirmAll?: () => void;
  progress?: SimilarMergeProgress | null;
} = {}) {
  const pages: Record<string, PageRead> = {
    Keep: pageRead("Keep", ["shared line", "keep only"]),
    Source: pageRead("Source", ["shared line", "source only"]),
    Third: pageRead("Third", ["third line"]),
  };
  vi.spyOn(backend(), "getPage").mockImplementation(async (name) => pages[name] ?? null);
  const [choice, setChoice] = createSignal<SimilarMergeChoice>({ keep: candidates[0], source: candidates[1] });
  const [confirming, setConfirming] = createSignal(options.confirming ?? false);
  const [error, setError] = createSignal<string | null>(options.error ?? null);
  const onConfirm = options.onConfirm ?? vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => (
    <SimilarMerge
      choice={choice()}
      candidates={candidates}
      onChoice={setChoice}
      onConfirm={onConfirm}
      onConfirmAll={options.onConfirmAll}
      confirming={confirming()}
      progress={options.progress}
      error={error()}
    />
  ), host);
  return { host, dispose, choice, setConfirming, setError, onConfirm };
}

it("previews kept then appended blocks, flags duplicates and confirms with file paths", async () => {
  const onConfirm = vi.fn();
  const { host, dispose } = mount({ onConfirm });
  try {
    await vi.waitFor(() => expect(host.querySelectorAll("[data-merge-preview] .similar-merge-block")).toHaveLength(4));
    expect(host.textContent).toContain("Source will have its 2 body blocks appended after Keep.");
    expect(host.querySelector("[data-merge-duplicates]")?.textContent).toContain("1 of those blocks");
    expect(host.querySelectorAll(".similar-merge-block[data-merge-from='keep']")).toHaveLength(2);
    expect(host.querySelectorAll(".similar-merge-block[data-merge-from='source']")).toHaveLength(2);
    expect(host.querySelectorAll(".similar-merge-block.duplicate")).toHaveLength(1);
    expect(host.querySelector(".similar-merge-block.duplicate")?.textContent).toContain("Duplicate");
    const previewToggle = host.querySelector<HTMLButtonElement>("[data-merge-source-only]")!;
    expect(previewToggle.textContent).toBe("Only source blocks");
    expect(previewToggle.getAttribute("aria-pressed")).toBe("false");
    previewToggle.click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-merge-preview] .similar-merge-block")).toHaveLength(2));
    expect(host.querySelectorAll(".similar-merge-block[data-merge-from='keep']")).toHaveLength(0);
    expect(host.querySelectorAll(".similar-merge-block[data-merge-from='source']")).toHaveLength(2);
    expect(host.querySelectorAll(".similar-merge-block.duplicate")).toHaveLength(1);
    expect(previewToggle.getAttribute("aria-pressed")).toBe("true");
    previewToggle.click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-merge-preview] .similar-merge-block")).toHaveLength(4));
    expect(host.textContent).toContain("Aliases and references to Source will point to Keep instead.");
    expect(host.textContent).toContain("Source will be moved to the recoverable trash.");
    const button = host.querySelector<HTMLButtonElement>(".similar-merge-confirm")!;
    expect(button.disabled).toBe(false);
    button.click();
    expect(onConfirm).toHaveBeenCalledWith({
      choice: { keep: candidates[0], source: candidates[1] },
      keepPath: "pages/Keep.md",
      sourcePath: "pages/Source.md",
    });
  } finally { dispose(); }
});

it("swaps keep and source and reloads the preview", async () => {
  const { host, dispose } = mount();
  try {
    await vi.waitFor(() => expect(host.querySelector("[data-merge-preview]")).toBeTruthy());
    const previewToggle = host.querySelector<HTMLButtonElement>("[data-merge-source-only]")!;
    previewToggle.click();
    await vi.waitFor(() => expect(previewToggle.getAttribute("aria-pressed")).toBe("true"));
    (host.querySelector(".similar-compare-swap") as HTMLElement).click();
    await vi.waitFor(() => expect(host.textContent).toContain("Keep will have its 2 body blocks appended after Source."));
    expect(previewToggle.getAttribute("aria-pressed")).toBe("false");
    expect(host.querySelectorAll("[data-merge-preview] .similar-merge-block")).toHaveLength(4);
    const selects = host.querySelectorAll<HTMLSelectElement>(".similar-compare-select");
    expect(selects[0].value).toBe("page\0Source");
    expect(selects[1].value).toBe("page\0Keep");
  } finally { dispose(); }
});

it("offers merging all remaining pages and shows batch progress", async () => {
  const onConfirmAll = vi.fn();
  const { host, dispose } = mount({
    onConfirmAll,
    progress: { done: 1, total: 2, current: "Third" },
  });
  try {
    await vi.waitFor(() => expect(host.querySelector("[data-merge-preview]")).toBeTruthy());
    expect(host.querySelector("[role='status']")?.textContent).toBe("Merging Third (1 / 2)…");
    const all = host.querySelector<HTMLButtonElement>("[data-merge-all]")!;
    expect(all.textContent).toBe("Merge remaining 2 pages");
    expect(all.disabled).toBe(false);
    all.click();
    expect(onConfirmAll).toHaveBeenCalledOnce();
  } finally { dispose(); }
});

it("disables confirmation while merging and shows an inline error", async () => {
  const { host, dispose } = mount({ confirming: true, error: "disk busy" });
  try {
    await vi.waitFor(() => expect(host.querySelector("[data-merge-preview]")).toBeTruthy());
    const button = host.querySelector<HTMLButtonElement>(".similar-merge-confirm")!;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe("Merging…");
    expect(host.querySelector("[role='alert']")?.textContent).toBe("disk busy");
  } finally { dispose(); }
});
it("chunks a large merged body preview and reveals more blocks on request", async () => {
  const keep = pageRead("Keep", Array.from({ length: 60 }, (_, i) => `keep ${i}`));
  const source = pageRead("Source", Array.from({ length: 60 }, (_, i) => `source ${i}`));
  vi.spyOn(backend(), "getPage").mockImplementation(async (name) => name === "Keep" ? keep : name === "Source" ? source : null);
  const [choice] = createSignal<SimilarMergeChoice>({ keep: candidates[0], source: candidates[1] });
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => (
    <SimilarMerge
      choice={choice()}
      candidates={candidates}
      onChoice={() => {}}
      onConfirm={() => {}}
      confirming={false}
      progress={null}
      error={null}
    />
  ), host);
  try {
    await vi.waitFor(() => expect(host.querySelectorAll("[data-merge-preview] .similar-merge-block")).toHaveLength(100));
    const more = host.querySelector<HTMLButtonElement>("[data-merge-load-more]")!;
    expect(more.textContent).toContain("20");
    more.click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-merge-preview] .similar-merge-block")).toHaveLength(120));
    expect(host.querySelector("[data-merge-load-more]")).toBeNull();
  } finally { dispose(); }
});
