import type { PageKind } from "./types";
import type { FriendlyPageMatchScope, ViewKind } from "./editor/queryIr";
import type { QueryDisplayDraft } from "./editor/queryDisplayDraft";

export interface PageTarget {
  name: string;
  pageKind: PageKind;
  path?: string;
}

/** Where a page now lives, for a view that showed `page`; null when it is not
 *  the page that moved. A rename's one answer for views of a moved page. */
export type PageFollower = (page: PageTarget) => PageTarget | null;

export type QueryPresentation = ViewKind;

export interface QueryRoute {
  kind: "query";
  id: string;
  sourceKind: "search" | "dsl";
  source: string;
  presentation: QueryPresentation;
  /** Each family inherits `presentation` until its own choice is set. */
  pagePresentation?: QueryPresentation;
  blockPresentation?: QueryPresentation;
  /** A present draft, including `{}`, replaces that family's inherited display. */
  pageDisplay?: QueryDisplayDraft;
  blockDisplay?: QueryDisplayDraft;
  /** Omitted means the historical names/aliases-only page membership. */
  pageMatchScope?: FriendlyPageMatchScope;
  /** A query opened from a block that asks for "Pages and blocks" shows both families; omitted
   *  means the query's own anchor decides which one is shown (dsl workspaces only). */
  resultKinds?: "pages-and-blocks";
}

/** One reader tab. viewId identifies the tab's view, while filename identifies
 * the asset; page and scale are saved per view in the graph session. */
export interface PdfRoute {
  kind: "pdf";
  viewId: string;
  filename: string;
  label: string;
  page?: number;
  scale?: number;
}

/** A bad saved PDF tab stays closable without discarding its containing pane. */
export interface InvalidRoute {
  kind: "invalid";
  title: string;
  message: string;
}

/** Side-by-side block comparison as a persistent tab: both block ids are
 *  graph keys, resolved against the live document when the tab renders. */
export interface BlockCompareRoute {
  kind: "block-compare";
  left: string;
  right: string;
}

export type Route =
  | { kind: "journals" }
  /** The Concord overview: a view of the derived conflict queue, never a file. */
  | { kind: "conflicts" }
  /** The full All Pages list: a view of the page inventory, never a file. */
  | { kind: "all-pages" }
  /** The full Namespaces tree: a view of the page-name inventory, never a file. */
  | { kind: "namespaces" }
  | { kind: "all-graphs" }
  /** The Markdown import panel as a tab: the same live progress/result view,
   *  never a file. */
  | { kind: "import" }
  | BlockCompareRoute
  | QueryRoute
  | PdfRoute
  | InvalidRoute
  | (PageTarget & {
    kind: "page";
    block?: string;
    path?: string;
    /** Sibling-index path to `block`, saved in a session for an ID-less block (navigation
     * never writes an `id::`); resolved by position on restore, then settled into `block`. */
    blockPos?: number[];
  });

/** A persisted sibling-index path (`blockPos`), or null when malformed. Bounded so
 * a hostile or corrupt session cannot make a restore walk an enormous path. */
export function parseBlockPos(raw: unknown): number[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 256) return null;
  return raw.every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000) ? raw.slice() as number[] : null;
}

/** Whether two routes name the same destination. History and session equality
 *  stay exact; a virtual route (Journals, Conflicts, All Pages, Namespaces,
 *  All graphs, the Markdown import tab) equals every route of its kind. */
export function sameRoute(a: Route, b: Route): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "journals" || a.kind === "conflicts" || a.kind === "all-pages" || a.kind === "namespaces" || a.kind === "all-graphs" || a.kind === "import") return true;
  if (a.kind === "query") return a.id === (b as QueryRoute).id;
  if (a.kind === "pdf") return a.viewId === (b as PdfRoute).viewId;
  if (a.kind === "block-compare") {
    const bb = b as BlockCompareRoute;
    return a.left === bb.left && a.right === bb.right;
  }
  if (a.kind === "invalid") return a === b;
  const bb = b as typeof a;
  return (
    a.name === bb.name && a.pageKind === bb.pageKind && a.block === bb.block && a.path === bb.path
  );
}
