// Opening a block in the right sidebar narrows the main pane, which re-wraps the rows above it. The
// block the person acted on (a Shift-clicked bullet, the block under its right-click menu) keeps its
// place in the view; the rows above give way instead of pushing it down.
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { initParser } from "../render/parse";
import { blockRef, resetStore } from "../document";
import { loadSingle } from "../document/workingSet";
import { closeContextMenu, openBlockInSidebar, rightSidebar, setRightSidebar } from "../ui";
import { setGraphMeta } from "../graphSession";
import { trackReadingLine } from "../scrollContainer";
import type { PageDto } from "../types";
import { Block } from "./Block";
import { ContextMenu } from "./ContextMenu";

beforeAll(() => initParser());
afterEach(() => {
  closeContextMenu();
  setRightSidebar([]);
  resetStore();
  setGraphMeta(null);
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

/** One block drawn in a pane's scroller (top 40, 800 wide), its row 300 below the scroller's top. The
 *  scroller tracks the reader's line, as a pane's does. */
function mount(): { scroller: HTMLElement; row: HTMLElement; state: { width: number; scrollTop: number; rowTop: number }; dispose: () => void } {
  loadSingle({
    name: "Bullets", kind: "page", title: "Bullets", pre_block: null,
    blocks: [{ id: "A", raw: "target block", collapsed: false, children: [] }],
  } as PageDto);
  const scroller = document.createElement("div");
  scroller.style.overflowY = "auto";
  document.body.append(scroller);
  const state = { width: 800, scrollTop: 0, rowTop: 300 };
  vi.spyOn(scroller, "getBoundingClientRect").mockImplementation(() => ({ top: 40, left: 0, width: state.width, bottom: 640 }) as DOMRect);
  Object.defineProperty(scroller, "clientWidth", { configurable: true, get: () => state.width });
  Object.defineProperty(scroller, "scrollTop", { configurable: true, get: () => state.scrollTop, set: (value: number) => { state.scrollTop = value; } });
  const dispose = render(() => <Block id="A" />, scroller);
  const row = scroller.querySelector<HTMLElement>('[data-block-id="A"] > .block-main')!;
  vi.spyOn(row, "getBoundingClientRect").mockImplementation(() => ({ top: state.rowTop - state.scrollTop, height: 40 }) as DOMRect);
  const stop = trackReadingLine(scroller);
  return { scroller, row, state, dispose: () => { stop(); dispose(); } };
}

/** The sidebar opened: the pane narrowed to 400 and the rows above re-wrapped, pushing this row 150 down. */
function reflow(view: ReturnType<typeof mount>) {
  Object.assign(view.state, { width: 400, rowTop: 450 });
  view.scroller.dispatchEvent(new Event("scroll"));
}

const rowTop = (view: ReturnType<typeof mount>) => view.row.getBoundingClientRect().top;

it("keeps a Shift-clicked block where it is when the right sidebar opens", async () => {
  const view = mount();
  try {
    const bullet = view.scroller.querySelector<HTMLElement>('[data-block-id="A"] > .block-main .bullet-container')!;
    bullet.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }));
    await vi.waitFor(() => expect(rightSidebar()).toHaveLength(1));
    expect(rightSidebar()[0]).toMatchObject({ kind: "block", page: "Bullets" });
    reflow(view);
    // Still 300 in the view, although the rows above it grew.
    expect(view.state.scrollTop).toBe(150);
    expect(rowTop(view)).toBe(300);
  } finally { view.dispose(); }
});

it("keeps the block under its right-click menu where it is when the menu opens it in the sidebar", () => {
  const view = mount();
  const menuHost = document.createElement("div");
  document.body.append(menuHost);
  const disposeMenu = render(() => <ContextMenu />, menuHost);
  try {
    setGraphMeta({ root: "/fixture" } as never);
    view.row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 350 }));
    const item = [...document.querySelectorAll<HTMLElement>(".ctx-item")].find((el) => /^Open in sidebar$/.test(el.textContent?.trim() ?? ""));
    expect(item).toBeDefined();
    item!.click();
    expect(rightSidebar()).toHaveLength(1);
    reflow(view);
    expect(view.state.scrollTop).toBe(150);
    expect(rowTop(view)).toBe(300);
  } finally { disposeMenu(); view.dispose(); }
});

it("anchors nothing in particular when the block is opened from elsewhere", () => {
  const view = mount();
  try {
    openBlockInSidebar(blockRef("A"));
    expect(rightSidebar()).toHaveLength(1);
    reflow(view);
    expect(view.state.scrollTop).toBe(0);
  } finally { view.dispose(); }
});
