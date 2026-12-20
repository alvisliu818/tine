// A write of the text a block already holds is not an edit. Layout-only
// navigation (closing a panel, toggling the sidebar, re-mounting a page) can
// reach a text commit that shows unchanged text; it must not leave an unsaved
// dot for bytes that never changed.
import { afterEach, beforeAll, expect, it } from "vitest";
import { initParser } from "../../render/parse";
import { setDoc } from "../model";
import { doc } from "../model";
import { resetStore } from "..";
import { setRaw } from "./blocks";
import { bindTestHost } from "../host/wiring.test.support";
import { isDirty } from "../host/wiring";

beforeAll(async () => {
  await initParser();
});

afterEach(() => {
  resetStore();
});

function load() {
  setDoc({
    byId: {
      b: { id: "b", raw: "hello", collapsed: false, parent: null, page: "P", children: [] },
    },
    pages: [{
      name: "P", kind: "page", title: "P", preBlock: null, roots: ["b"],
      format: "md", readOnly: false, guide: false, id: "pages/P.md",
    }],
    feed: ["P"],
    loaded: true,
  });
}

it("writing the bytes a block already holds marks nothing dirty", async () => {
  load();
  await bindTestHost();
  setRaw("b", doc.byId.b.raw);
  expect(doc.byId.b.raw).toBe("hello");
  expect(isDirty("P")).toBe(false);
});

it("a real change still marks the page dirty", async () => {
  load();
  await bindTestHost();
  setRaw("b", "changed");
  expect(doc.byId.b.raw).toBe("changed");
  expect(isDirty("P")).toBe(true);
});
