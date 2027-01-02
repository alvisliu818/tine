// Mermaid diagrams for ```mermaid fences. Mermaid is heavy (and each diagram
// type is its own chunk), so the library is imported on the first diagram a
// page actually renders. Mermaid v13 renders to an SVG string without touching
// the DOM; the repo's CSP needs no eval, and `securityLevel: "strict"` keeps
// label HTML escaped and click handlers inert.
import type { Mermaid } from "mermaid";

export type MermaidTheme = "light" | "dark";

export interface MermaidRender {
  svg: string;
  width: number;
  height: number;
}

let mermaidMod: Promise<Mermaid> | null = null;
let instance = 0;

function loadMermaid(): Promise<Mermaid> {
  if (!mermaidMod) {
    mermaidMod = import("mermaid").then(
      (module) => {
        const api = module.default;
        api.initialize({ startOnLoad: false, securityLevel: "strict" });
        return api;
      },
      (error) => {
        // A failed chunk load is retried by the next diagram instead of being
        // cached as a permanent failure.
        mermaidMod = null;
        throw error;
      },
    );
  }
  return mermaidMod;
}

/** Draw `source` as an SVG for the given app theme. Every call gets a fresh
 *  root id so the same block shown in two places keeps distinct SVG ids. */
export async function renderMermaid(source: string, theme: MermaidTheme): Promise<MermaidRender> {
  const mermaid = await loadMermaid();
  const result = await mermaid.render(`tine-mermaid-${++instance}`, source, {
    config: { theme: theme === "dark" ? "dark" : "default" },
  });
  return { svg: result.svg, width: result.width, height: result.height };
}

/** The user-facing detail for a failed render (MermaidError messages carry the
 *  line/column and a source caret, which is exactly what an author needs). */
export function mermaidErrorMessage(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) {
    const message = String((error as { message: unknown }).message ?? "").trim();
    if (message) return message;
  }
  return String(error ?? "").trim();
}

/** Whether a fenced code block's info string asks for Mermaid. */
export function isMermaidLang(lang: string): boolean {
  return lang.trim().toLowerCase() === "mermaid";
}
