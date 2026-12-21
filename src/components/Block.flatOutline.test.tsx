import { afterEach, beforeAll, expect, it } from "vitest";
import { render } from "solid-js/web";
import { initParser } from "../render/parse";
import { resetStore } from "../document";
import { setDoc, type FeedPage, type Node as StoreNode } from "../document/model";
import { Block } from "./Block";
import { FLAT_BULLET_LEVELS } from "../flattenOutlineSetting";

// The flattened outline's only structure cue is the bullet's colour, so it has
// to name the level exactly and wrap: depth 0..6 → hues 1..6, 1.
beforeAll(async () => {
  await initParser();
});

afterEach(() => {
  resetStore();
  document.body.innerHTML = "";
});

const DEPTHS = 7;

function chain(): { byId: Record<string, StoreNode>; root: string } {
  const ids = Array.from({ length: DEPTHS }, (_, i) => `d${i}`);
  const byId = Object.fromEntries(ids.map((id, i) => [id, {
    id, raw: `level ${i}`, collapsed: false, page: "Flat", parent: i === 0 ? null : ids[i - 1],
    children: i + 1 < DEPTHS ? [ids[i + 1]] : [],
  } satisfies StoreNode]));
  return { byId, root: ids[0] };
}

function page(roots: string[]): FeedPage {
  return { name: "Flat", kind: "page", title: "Flat", preBlock: null, roots, format: "md", readOnly: false, guide: false };
}

it("colours each row's bullet by its level and cycles the palette", () => {
  const { byId, root } = chain();
  setDoc({ byId, pages: [page([root])], feed: ["Flat"], loaded: true });
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => <Block id={root} />, host);
  try {
    const hues = [...host.querySelectorAll<HTMLElement>(".ls-block")]
      .map((el) => el.style.getPropertyValue("--flat-bullet-color"));
    expect(hues).toEqual(Array.from({ length: DEPTHS }, (_, depth) => `var(--flat-bullet-${(depth % FLAT_BULLET_LEVELS) + 1})`));
    // The level number a row prints (1 = top level) rides on the bullet too.
    const levels = [...host.querySelectorAll<HTMLElement>(".bullet-container")].map((el) => el.dataset.flatLevel);
    expect(levels).toEqual(Array.from({ length: DEPTHS }, (_, depth) => String(depth + 1)));
  } finally {
    dispose();
  }
});
