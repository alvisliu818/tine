import { afterEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { GuideRefreshDialog } from "./GuideRefreshDialog";
import { backend } from "../backend";
import { setGuideRefreshRequest } from "../guide";
import { setGraphMeta } from "../graphSession";
import { setToasts } from "../toasts";

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  setGuideRefreshRequest(null);
  setGraphMeta(null);
  setToasts([]);
  vi.restoreAllMocks();
});

async function seed() {
  const meta = await backend().loadGraph("");
  if (meta.kind === "focused_existing") throw new Error("mock graph unexpectedly focused another window");
  setGraphMeta({ ...meta.meta, root: "/mock/guide-refresh-dialog", guide_announced: true });
}

function mount() {
  setGuideRefreshRequest({
    title: "Tine Guide",
    pageName: "Tine-guide/Tine Guide",
    preview: {
      name: "tine-guide/Tine Guide",
      missing_pages: ["tine-guide/Missing"],
      unchanged_pages: ["tine-guide/Tine Guide"],
      differing_pages: ["tine-guide/Variant A", "tine-guide/Variant B"],
    },
  });
  dispose = render(() => <GuideRefreshDialog />, document.body);
  return [...document.querySelectorAll<HTMLInputElement>(".guide-refresh-page input")];
}

it("lists differing pages checked and replaces only the pages still selected", async () => {
  const copy = vi.spyOn(backend(), "copyGuideIntoGraph").mockResolvedValue({
    name: "tine-guide/Tine Guide",
    created: false,
    replaced_pages: ["tine-guide/Variant A"],
  });
  await seed();
  const boxes = mount();
  expect(boxes.map((box) => box.checked)).toEqual([true, true]);
  expect(document.querySelector(".guide-refresh-missing")?.textContent).toContain("1 missing Guide page");
  boxes[1].click();
  const primary = document.querySelector<HTMLButtonElement>(".guide-refresh-modal button[type=submit]")!;
  expect(primary.textContent).toContain("Replace 1 page");
  document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(copy).toHaveBeenCalledWith("Tine Guide", "replace-page", ["tine-guide/Variant A"]));
  expect(document.querySelector(".guide-refresh-modal")).toBeNull();
});

it("disables replacement with no selection and cancel writes nothing", async () => {
  const copy = vi.spyOn(backend(), "copyGuideIntoGraph");
  await seed();
  const boxes = mount();
  boxes[0].click();
  boxes[1].click();
  const primary = document.querySelector<HTMLButtonElement>(".guide-refresh-modal button[type=submit]")!;
  expect(primary.disabled).toBe(true);
  document.querySelector<HTMLButtonElement>(".guide-refresh-modal .export-btn-secondary")!.click();
  expect(document.querySelector(".guide-refresh-modal")).toBeNull();
  expect(copy).not.toHaveBeenCalled();
});
