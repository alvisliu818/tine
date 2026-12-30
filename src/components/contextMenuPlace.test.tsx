import { describe, expect, it } from "vitest";
import { contextMenuMaxHeight, placeContextMenu, placeFixedSubmenu, placeSubmenu } from "./ContextMenu";

// Viewport-aware menu placement (the "Delete namespace" nit: a tall menu opened
// low in the sidebar spilled off the bottom and clipped its items). Margin = 6.
const VW = 1000;
const VH = 800;
const place = (x: number, y: number, w: number, h: number) => placeContextMenu(x, y, w, h, VW, VH);

describe("placeContextMenu", () => {
  it("opens down from the cursor when there is room below", () => {
    expect(place(120, 100, 180, 200)).toEqual({ left: 120, top: 100 });
  });

  it("flips up (bottom anchored at the cursor) when opening down would overflow", () => {
    // y=760, h=200 → down-edge 960 > 800 → open up: top = 760 - 200 = 560.
    expect(place(120, 760, 180, 200)).toEqual({ left: 120, top: 560 });
  });

  it("clamps to the top edge when the menu is taller than the viewport", () => {
    // Even flipped up (y - h = -100) it overflows the top → clamp to margin.
    expect(place(120, 700, 180, 900)).toEqual({ left: 120, top: 6 });
  });

  it("clamps horizontally so the right edge stays on-screen", () => {
    // x=950, w=180 → right edge 1130 > 1000 → left = 1000 - 180 - 6 = 814.
    expect(place(950, 100, 180, 200).left).toBe(814);
  });

  it("never places past the left/top margin (a near-edge click is nudged to the margin)", () => {
    expect(place(2, 2, 180, 100)).toEqual({ left: 6, top: 6 });
  });

  it("just fits below when the down-edge lands exactly on the safe boundary", () => {
    // down-edge = y + h = 794 = vh - margin → not greater → stays down.
    expect(place(50, 594, 180, 200)).toEqual({ left: 50, top: 594 });
  });
});

describe("contextMenuMaxHeight", () => {
  it("leaves menus that fit the viewport uncapped", () => {
    expect(contextMenuMaxHeight(200, 800)).toBeNull();
    expect(contextMenuMaxHeight(788, 800)).toBeNull();
  });

  it("caps a menu taller than the viewport so its own list can scroll", () => {
    expect(contextMenuMaxHeight(900, 800)).toBe(788);
    expect(contextMenuMaxHeight(500, 300)).toBe(288);
  });

  it("never returns a negative cap for tiny viewports", () => {
    expect(contextMenuMaxHeight(100, 8)).toBe(0);
  });
});

// GH #471: a submenu was pure CSS at `left: 100%`, so a menu opened over a
// table's rightmost column pushed "Show children as →" off the screen. Margin = 6.
describe("placeSubmenu", () => {
  it("prefers physical left in RTL, falls back right, then overlays", () => {
    expect(placeSubmenu(400, 180, 160, VW, 6, true)).toBe("left");
    expect(placeSubmenu(10, 180, 160, VW, 6, true)).toBe("right");
    expect(placeSubmenu(6, 180, 160, 330, 6, true)).toBe("over");
  });
  const side = (menuLeft: number, submenuWidth: number, vw = VW) =>
    placeSubmenu(menuLeft, 180, submenuWidth, vw);

  it("opens right when the pair fits", () => {
    expect(side(120, 160)).toBe("right");
  });

  it("mirrors to the left rather than leaving the window", () => {
    // 800 + 180 + 160 = 1140 > 1000 - 6, and 800 - 160 = 640 >= 6.
    expect(side(800, 160)).toBe("left");
  });

  it("takes the right side when it fits exactly to the safe boundary", () => {
    // 654 + 180 + 160 = 994 = vw - margin → not greater → stays right.
    expect(side(654, 160)).toBe("right");
  });

  it("overlays the menu when the viewport is too narrow for either side", () => {
    // A phone: menu clamped near the left edge, and neither side has room.
    expect(side(6, 160, 330)).toBe("over");
  });

  it("prefers left over overlaying whenever the left side has room", () => {
    expect(side(170, 160, 340)).toBe("left");
  });
});

describe("placeFixedSubmenu", () => {
  const item = { left: 120, right: 300, top: 300 };
  const placeFixed = (width: number, height: number, vw = VW, vh = VH, rtl = false) =>
    placeFixedSubmenu(item, width, height, vw, vh, 6, rtl);

  it("opens right beside the row when it fits", () => {
    expect(placeFixed(180, 120)).toEqual({ left: 300, top: 296 });
  });

  it("flips to the left when the right edge would leave the window", () => {
    // 900 + 180 = 1080 > 994, while 800 - 180 = 620 fits.
    expect(placeFixedSubmenu({ left: 800, right: 900, top: 300 }, 180, 120, VW, VH)).toEqual({ left: 620, top: 296 });
  });

  it("prefers physical left in RTL and flips right when left has no room", () => {
    expect(placeFixed(180, 120, VW, VH, true).left).toBe(300);
    expect(placeFixedSubmenu({ left: 400, right: 500, top: 300 }, 180, 120, VW, VH, 6, true).left).toBe(220);
  });

  it("clamps narrow viewports horizontally instead of overlaying inline", () => {
    expect(placeFixed(180, 120, 320, VH)).toEqual({ left: 134, top: 296 });
    expect(placeFixed(180, 120, 160, VH)).toEqual({ left: 6, top: 296 });
  });

  it("clamps the top so the submenu stays above the bottom margin", () => {
    expect(placeFixed(180, 160, 1000, 400)).toEqual({ left: 300, top: 234 });
  });
});
