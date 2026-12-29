import { afterEach, expect, it, vi, type Mock } from "vitest";
import { render } from "solid-js/web";
import type { GitHistoryVersion, PageGitFileContent, PageGitHistory } from "../backendTypes";
import { backend } from "../backend";
import { GitHistoryDialog } from "./GitHistoryDialog";
import { closeGitHistory, openGitHistory } from "../gitHistoryState";

const page = { name: "Notes", path: "pages/Notes.md" };

const versions: GitHistoryVersion[] = [
  { rev: null, short_rev: null, time: null, author: null, summary: null, exists: true },
  { rev: "a".repeat(40), short_rev: "aaaaaaa", time: 1700000300, author: "Me", summary: "third edit", exists: true },
  { rev: "b".repeat(40), short_rev: "bbbbbbb", time: 1700000200, author: "Me", summary: "second edit", exists: true },
  { rev: "c".repeat(40), short_rev: "ccccccc", time: 1700000100, author: "Me", summary: "create page", exists: true },
];

const history: PageGitHistory = { available: true, reason: null, versions, truncated: false };

const contents: Record<string, PageGitFileContent> = {
  worktree: { exists: true, text: "line1\nline2 current\nline3\n" },
  ["a".repeat(40)]: { exists: true, text: "line1\nline2 third\nline3\n" },
  ["b".repeat(40)]: { exists: true, text: "line1\nline2 second\nline3\n" },
  ["c".repeat(40)]: { exists: true, text: "line1\n" },
};

function mockHistory(answer: PageGitHistory = history) {
  vi.spyOn(backend(), "pageGitHistory" as never).mockResolvedValue(answer);
  const readVersion = vi.spyOn(backend(), "pageGitVersion" as never) as unknown as Mock;
  readVersion.mockImplementation(async (_path: string, rev: string | null) =>
    contents[rev ?? "worktree"] ?? { exists: false, text: "" });
}

function mount() {
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => <GitHistoryDialog />, host);
  return { host, dispose };
}

afterEach(() => {
  closeGitHistory();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("shows the latest change by default, and clicking a version compares it with its neighbor", async () => {
  mockHistory();
  const { host, dispose } = mount();
  try {
    openGitHistory(page);
    await vi.waitFor(() => expect(host.querySelectorAll("[data-git-history-version]")).toHaveLength(4));
    await vi.waitFor(() => expect(host.querySelector("[data-diff-kind='removed']")?.textContent).toContain("line2 second"));
    expect(host.textContent).toContain("Git history — Notes");
    expect(host.querySelector("[data-git-history-side='older']")?.textContent).toContain("second edit");
    expect(host.querySelector("[data-git-history-side='newer']")?.textContent).toContain("third edit");
    expect(host.querySelector("[data-diff-kind='added']")?.textContent).toContain("line2 third");
    expect(host.textContent).toContain("+1");
    expect(host.textContent).toContain("-1");

    const createButton = [...host.querySelectorAll<HTMLButtonElement>(".git-history-item-main")]
      .find((button) => button.textContent?.includes("create page"))!;
    createButton.click();
    await vi.waitFor(() => expect(host.querySelector("[data-git-history-side='older']")?.textContent).toContain("create page"));
    expect(host.querySelector("[data-git-history-side='newer']")?.textContent).toContain("second edit");
    await vi.waitFor(() => expect(host.querySelectorAll("[data-diff-kind='added']")).toHaveLength(2));
    expect(host.textContent).toContain("+2");

    const only = host.querySelector<HTMLButtonElement>(".git-history-only")!;
    only.click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-diff-kind='same']")).toHaveLength(0));
    expect(host.querySelectorAll("[data-diff-kind='added']")).toHaveLength(2);
  } finally {
    dispose();
  }
});

it("lets the user check any two versions to compare them", async () => {
  mockHistory();
  const version = vi.spyOn(backend(), "pageGitVersion" as never);
  const { host, dispose } = mount();
  try {
    openGitHistory(page);
    await vi.waitFor(() => expect(host.querySelectorAll("[data-git-history-version]")).toHaveLength(4));
    const checkboxes = [...host.querySelectorAll<HTMLInputElement>(".git-history-check")];
    checkboxes[0].click(); // working tree
    checkboxes[3].click(); // create page
    await vi.waitFor(() => expect(host.querySelector("[data-git-history-side='older']")?.textContent).toContain("create page"));
    expect(host.querySelector("[data-git-history-side='newer']")?.textContent).toContain("Working tree (current)");
    await vi.waitFor(() => expect(host.querySelector("[data-diff-kind='added']")?.textContent).toContain("line2 current"));
    expect(version).toHaveBeenCalledWith("pages/Notes.md", null);
    expect(version).toHaveBeenCalledWith("pages/Notes.md", "c".repeat(40));
    expect(host.querySelectorAll("[data-diff-kind='removed']")).toHaveLength(0);
    expect(host.textContent).toContain("+2");
  } finally {
    dispose();
  }
});

it("lets the user view the two versions in separate side-by-side split panels", async () => {
  mockHistory();
  const { host, dispose } = mount();
  try {
    openGitHistory(page);
    await vi.waitFor(() => expect(host.querySelectorAll("[data-git-history-version]")).toHaveLength(4));
    await vi.waitFor(() => expect(host.querySelector("[data-diff-kind='removed']")?.textContent).toContain("line2 second"));

    const toggle = host.querySelector<HTMLButtonElement>("[data-git-history-split-toggle]")!;
    expect(toggle.textContent).toContain("Split panels");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(host.querySelector("[data-git-history-split]")).toBeNull();

    toggle.click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-git-history-panel]")).toHaveLength(2));
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector(".git-history")?.classList.contains("split-view")).toBe(true);
    expect(host.querySelector(".git-history-diff")).toBeNull();
    expect(host.querySelectorAll(".git-history-split-scroll")).toHaveLength(2);

    const older = host.querySelector<HTMLElement>("[data-git-history-panel='older']")!;
    const newer = host.querySelector<HTMLElement>("[data-git-history-panel='newer']")!;
    expect(older.textContent).toContain("line1");
    expect(older.textContent).toContain("line2 second");
    expect(older.textContent).not.toContain("line2 third");
    expect(newer.textContent).toContain("line1");
    expect(newer.textContent).toContain("line2 third");
    expect(newer.textContent).not.toContain("line2 second");
    expect(older.querySelectorAll("[data-diff-kind='removed']")).toHaveLength(1);
    expect(older.querySelectorAll("[data-diff-kind='added']")).toHaveLength(0);
    expect(newer.querySelectorAll("[data-diff-kind='added']")).toHaveLength(1);
    expect(newer.querySelectorAll("[data-diff-kind='removed']")).toHaveLength(0);

    host.querySelector<HTMLButtonElement>(".git-history-only")!.click();
    await vi.waitFor(() => expect(older.querySelectorAll("[data-diff-kind='same']")).toHaveLength(0));
    expect(newer.querySelectorAll("[data-diff-kind='same']")).toHaveLength(0);
    expect(older.textContent).not.toContain("line1");
    expect(newer.textContent).not.toContain("line1");

    toggle.click();
    await vi.waitFor(() => expect(host.querySelector("[data-git-history-split]")).toBeNull());
    expect(host.querySelector(".git-history-diff")).not.toBeNull();
  } finally {
    dispose();
  }
});

it("ignores delayed scroll echoes so quick upward scroll steps are not undone", async () => {
  mockHistory();
  const { host, dispose } = mount();
  try {
    openGitHistory(page);
    await vi.waitFor(() => expect(host.querySelectorAll("[data-git-history-version]")).toHaveLength(4));
    await vi.waitFor(() => expect(host.querySelector("[data-diff-kind='removed']")?.textContent).toContain("line2 second"));
    host.querySelector<HTMLButtonElement>("[data-git-history-split-toggle]")!.click();
    await vi.waitFor(() => expect(host.querySelectorAll(".git-history-split-scroll")).toHaveLength(2));
    const [older, newer] = [...host.querySelectorAll<HTMLDivElement>(".git-history-split-scroll")];

    older.scrollTop = 400;
    older.dispatchEvent(new Event("scroll"));
    expect(newer.scrollTop).toBe(400);

    // The user scrolls up again before the target's queued scroll event fires;
    // that delayed echo must not write the target's older position back.
    older.scrollTop = 300;
    newer.dispatchEvent(new Event("scroll"));
    expect(older.scrollTop).toBe(300);
    older.dispatchEvent(new Event("scroll"));
    expect(newer.scrollTop).toBe(300);

    older.scrollLeft = 120;
    older.dispatchEvent(new Event("scroll"));
    expect(newer.scrollLeft).toBe(120);
    older.scrollLeft = 60;
    newer.dispatchEvent(new Event("scroll"));
    expect(older.scrollLeft).toBe(60);
    older.dispatchEvent(new Event("scroll"));
    expect(newer.scrollLeft).toBe(60);
  } finally {
    dispose();
  }
});

it("loads block history and diffs the block subtree including descendants", async () => {
  const blockVersions: GitHistoryVersion[] = [
    { rev: null, short_rev: null, time: null, author: null, summary: null, exists: true },
    { rev: "d".repeat(40), short_rev: "ddddddd", time: 1700000200, author: "Me", summary: "change child", exists: true },
    { rev: "e".repeat(40), short_rev: "eeeeeee", time: 1700000100, author: "Me", summary: "create block", exists: true },
  ];
  const blockHistory = vi.spyOn(backend(), "blockGitHistory" as never).mockResolvedValue({
    available: true, reason: null, versions: blockVersions, truncated: false,
  });
  const blockContents: Record<string, PageGitFileContent> = {
    worktree: { exists: true, text: "- Parent\n  id:: block-1\n  - child current\n" },
    ["d".repeat(40)]: { exists: true, text: "- Parent\n  id:: block-1\n  - child current\n" },
    ["e".repeat(40)]: { exists: true, text: "- Parent\n  id:: block-1\n  - child original\n" },
  };
  const blockVersion = vi.spyOn(backend(), "blockGitVersion" as never) as unknown as Mock;
  blockVersion.mockImplementation(async (_path: string, _blockId: string, rev: string | null) =>
    blockContents[rev ?? "worktree"] ?? { exists: false, text: "" });
  const { host, dispose } = mount();
  try {
    openGitHistory({ name: "Parent", path: "pages/Notes.md", kind: "block", blockId: "block-1" });
    await vi.waitFor(() => expect(host.querySelectorAll("[data-git-history-version]")).toHaveLength(3));
    expect(blockHistory).toHaveBeenCalledWith("pages/Notes.md", "block-1");
    expect(host.querySelector(".git-history-path")?.textContent).toContain("pages/Notes.md · block-1");
    await vi.waitFor(() => expect(host.querySelector("[data-diff-kind='removed']")?.textContent).toContain("child original"));
    expect(host.querySelector("[data-diff-kind='added']")?.textContent).toContain("child current");
    expect(blockVersion).toHaveBeenCalledWith("pages/Notes.md", "block-1", "e".repeat(40));
    expect(host.textContent).toContain("id:: block-1");
  } finally {
    dispose();
  }
});

it("loads block history by outline path when the block has no persisted id", async () => {
  const versions: GitHistoryVersion[] = [
    { rev: null, short_rev: null, time: null, author: null, summary: null, exists: true },
    { rev: "a".repeat(40), short_rev: "aaaaaaa", time: 1700000100, author: "Me", summary: "edit block", exists: true },
  ];
  const blockHistory = vi.spyOn(backend(), "blockGitHistory" as never).mockResolvedValue({
    available: true, reason: null, versions, truncated: false,
  });
  const blockVersion = vi.spyOn(backend(), "blockGitVersion" as never) as unknown as Mock;
  blockVersion.mockImplementation(async (_path: string, _blockId: string, rev: string | null) =>
    rev === null
      ? { exists: true, text: "- new text\n" }
      : { exists: true, text: "- old text\n" });
  const { host, dispose } = mount();
  try {
    openGitHistory({ name: "Leaf", path: "pages/Notes.md", kind: "block", blockPath: [1, 0] });
    await vi.waitFor(() => expect(host.querySelectorAll("[data-git-history-version]")).toHaveLength(2));
    expect(blockHistory).toHaveBeenCalledWith("pages/Notes.md", "", undefined, [1, 0]);
    expect(host.querySelector(".git-history-path")?.textContent).toContain("pages/Notes.md · 1.0");
    await vi.waitFor(() => expect(host.querySelector("[data-diff-kind='removed']")?.textContent).toContain("old text"));
    expect(blockVersion).toHaveBeenCalledWith("pages/Notes.md", "", "a".repeat(40), [1, 0]);
  } finally {
    dispose();
  }
});

it("renders huge diffs in chunks and loads more rows on demand", async () => {
  const rev = "f".repeat(40);
  const oldLines = Array.from({ length: 260 }, (_, i) => `line ${i}`).join("\n") + "\n";
  const newLines = Array.from({ length: 260 }, (_, i) => `line ${i}${i === 259 ? " changed" : ""}`).join("\n") + "\n";
  vi.spyOn(backend(), "pageGitHistory" as never).mockResolvedValue({
    available: true, reason: null, truncated: false,
    versions: [
      { rev: null, short_rev: null, time: null, author: null, summary: null, exists: true },
      { rev, short_rev: "fffffff", time: 1700000100, author: "Me", summary: "big edit", exists: true },
    ],
  });
  const readVersion = vi.spyOn(backend(), "pageGitVersion" as never) as unknown as Mock;
  readVersion.mockImplementation(async (_path: string, value: string | null) =>
    value === null ? { exists: true, text: newLines } : { exists: true, text: oldLines });
  const { host, dispose } = mount();
  try {
    openGitHistory(page);
    await vi.waitFor(() => expect(host.querySelectorAll("[data-git-history-version]")).toHaveLength(2));
    await vi.waitFor(() => expect(host.querySelectorAll(".git-history-diff-row").length).toBeGreaterThan(0));
    expect(host.querySelectorAll(".git-history-diff-row")).toHaveLength(200);
    const more = host.querySelector<HTMLButtonElement>("[data-git-history-load-more]")!;
    expect(more.textContent).toContain("Show");
    more.click();
    await vi.waitFor(() => expect(host.querySelectorAll(".git-history-diff-row").length).toBeGreaterThan(200));
    expect(host.querySelectorAll(".git-history-diff-row").length).toBeLessThanOrEqual(400);
  } finally {
    dispose();
  }
});

it("reports an unavailable graph and loading failures, and closes from its header button", async () => {
  mockHistory({ available: false, reason: "not-repository", versions: [], truncated: false });
  const { host, dispose } = mount();
  try {
    openGitHistory(page);
    await vi.waitFor(() => expect(host.textContent).toContain("This graph is not in a Git repository"));
    host.querySelector<HTMLButtonElement>(".similar-overview-close")!.click();
    await vi.waitFor(() => expect(host.querySelector("[data-git-history-dialog]")).toBeNull());
  } finally {
    dispose();
  }

  vi.spyOn(backend(), "pageGitHistory" as never).mockRejectedValue(new Error("disk exploded"));
  const second = mount();
  try {
    openGitHistory(page);
    await vi.waitFor(() => expect(second.host.textContent).toContain("Couldn't load Git history: Error: disk exploded"));
  } finally {
    second.dispose();
  }
});

it("chunks long version lists and reveals older entries on demand", async () => {
  const longVersions: GitHistoryVersion[] = Array.from({ length: 130 }, (_, index) => ({
    rev: (index + 1).toString(16).padStart(40, "0"),
    short_rev: (index + 1).toString(16).padStart(7, "0"),
    time: 1700000000 - index,
    author: "Me",
    summary: `edit ${index}`,
    exists: true,
  }));
  mockHistory({ available: true, reason: null, versions: longVersions, truncated: false });
  const { host, dispose } = mount();
  try {
    openGitHistory(page);
    await vi.waitFor(() => expect(host.querySelectorAll("[data-git-history-version]")).toHaveLength(100));
    const more = host.querySelector<HTMLButtonElement>("[data-git-history-show-more-versions]")!;
    expect(more.textContent).toContain("30");
    more.click();
    expect(host.querySelectorAll("[data-git-history-version]")).toHaveLength(130);
    expect(host.querySelector("[data-git-history-show-more-versions]")).toBeNull();
  } finally {
    dispose();
  }
});