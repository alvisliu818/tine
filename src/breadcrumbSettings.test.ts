import { afterEach, describe, expect, it, vi } from "vitest";
import { BREADCRUMB_RAINBOW, breadcrumbHighlightLast, breadcrumbHighlightPalette, resetBreadcrumbSettingsForTests, setBreadcrumbHighlightLast } from "./breadcrumbSettings";

afterEach(() => vi.unstubAllGlobals());

describe("breadcrumb highlight colours", () => {
  it("are the rainbow until the setting lists a colour", () => {
    expect(breadcrumbHighlightPalette("")).toEqual([...BREADCRUMB_RAINBOW]);
    expect(breadcrumbHighlightPalette(" ,  ")).toEqual([...BREADCRUMB_RAINBOW]);
    expect(breadcrumbHighlightPalette(" tomato , teal ")).toEqual(["tomato", "teal"]);
  });

  it("keep only the colours the engine can draw, and are the rainbow when it can draw none", () => {
    vi.stubGlobal("CSS", { supports: (_property: string, value: string) => value !== "not-a-color" });
    expect(breadcrumbHighlightPalette("tomato, not-a-color, teal")).toEqual(["tomato", "teal"]);
    expect(breadcrumbHighlightPalette("not-a-color")).toEqual([...BREADCRUMB_RAINBOW]);
  });

  it("follow the setting's own colours once it has some", () => {
    resetBreadcrumbSettingsForTests(true, false, 560, 480, true, true, true, 12, true, 0, "tomato");
    expect(breadcrumbHighlightPalette()).toEqual(["tomato"]);
    expect(breadcrumbHighlightLast()).toBe(0);
  });

  it("clamp the highlight count to whole numbers a trail can have", () => {
    resetBreadcrumbSettingsForTests();
    setBreadcrumbHighlightLast(3.6);
    expect(breadcrumbHighlightLast()).toBe(4);
    setBreadcrumbHighlightLast(-2);
    expect(breadcrumbHighlightLast()).toBe(0);
    setBreadcrumbHighlightLast(500);
    expect(breadcrumbHighlightLast()).toBe(50);
  });
});
