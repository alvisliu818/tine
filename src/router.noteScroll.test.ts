// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const writes = vi.hoisted(() => [] as unknown[][]);
vi.mock("./scrollMemory", () => ({
  readScrollMemory: () => 0,
  writeScrollMemory: (...args: unknown[]) => { writes.push(args); },
}));

import { createPaneRouter } from "./router";

let scroller: HTMLDivElement;

beforeEach(() => {
  writes.length = 0;
  scroller = document.createElement("div");
  scroller.className = "main-content";
  document.body.append(scroller);
});

afterEach(() => {
  scroller.remove();
});

it("writes the shared tine.scroll memory only while note memory is enabled", () => {
  const router = createPaneRouter("note-scroll-test");
  router.setScrollerElement(scroller);
  router.openPage("Alpha", "page");
  scroller.scrollTop = 120;

  // A floating viewer window reads shared positions on entry but never writes
  // the note; its own per-route position stays in the router's in-memory map.
  router.setNoteScrollMemory(false);
  router.captureScroll();
  expect(writes).toEqual([]);

  router.setNoteScrollMemory(true);
  router.captureScroll();
  expect(writes).toEqual([["Alpha", null, 120]]);
});
