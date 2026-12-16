// Relative resource paths for embedded hosts.
//
// Upstream Tine graphs keep every attachment under the graph's `assets/`
// directory: `assetRelPath` strips everything up to and including `assets/`
// and the backend reads that name from assets/. Obsidian vaults instead let a
// note link any vault file relative to its own directory (`![](./a.png)`,
// `![](../attachments/b.pdf)`) or from the vault root (`/img/c.png`), and only
// when the embedded host opts in (`setPageRelativeResources(true)`) do those
// authored paths resolve that way. Without the opt-in every helper here keeps
// the legacy assets-relative answer byte-for-byte.
//
// The backend still receives a single string. A leading `/` marks a
// graph-root-relative path that does not live under `assets/` (a valid Tine
// asset name never starts with `/`, so the two namespaces cannot collide); the
// Obsidian adapter maps it to the vault file and every other backend refuses it
// as an invalid asset name, exactly as such paths failed before.

let pageRelative = false;

/** Embedded hosts whose notes use page-relative paths turn this on at boot. */
export function setPageRelativeResources(enabled: boolean): void {
  pageRelative = enabled;
}

export function pageRelativeResourcesEnabled(): boolean {
  return pageRelative;
}

/** Legacy `tine_core::local_target::asset_rel_path`: the name after the first
 * `assets/` directory (case-insensitive), or null when there is none. */
export function legacyAssetRelPath(url: string): string | null {
  const normalized = url.replace(/\\/g, "/");
  const at = normalized.toLowerCase().indexOf("assets/");
  return at < 0 ? null : normalized.slice(at + "assets/".length);
}

export interface ResolvedPath {
  kind: "graph" | "outside";
  path: string;
}

/** Resolve a graph path against the directory that owns `pagePath`. Parent
 * steps that leave the graph root are retained as an `outside` path, matching
 * `graphRelative` in relativeFileLink.ts. O(path segments). */
export function resolveFromPageDir(path: string, pagePath: string): ResolvedPath {
  const segments = pagePath
    .replace(/\\/g, "/")
    .split("/")
    .slice(0, -1)
    .filter((part) => part && part !== ".");
  let escapes = 0;
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (segments.length) segments.pop();
      else escapes++;
    } else {
      segments.push(part);
    }
  }
  const joined = segments.join("/");
  if (escapes) return { kind: "outside", path: `${"../".repeat(escapes)}${joined}` };
  return joined ? { kind: "graph", path: joined } : { kind: "graph", path: "" };
}

/** Strip a local destination's `?query`/`#fragment` and decode `%XX` once.
 * An invalid escape stays literal, as a stray `%` is a filename character. */
function cleanLocalDestination(dest: string): string {
  let path = dest.trim().replace(/\\/g, "/");
  const tail = path.search(/[?#]/);
  if (tail >= 0) path = path.slice(0, tail);
  if (path.includes("%")) {
    try {
      path = decodeURIComponent(path);
    } catch { /* keep the authored text when it is not valid encoding */ }
  }
  return path;
}

/** Map a resolved graph path onto the backend's single-name protocol. */
function backendName(target: ResolvedPath): string | null {
  if (target.kind === "outside") return legacyAssetRelPath(target.path) ?? null;
  const path = target.path;
  if (!path) return null;
  if (path.toLowerCase().startsWith("assets/")) {
    const rel = path.slice("assets/".length);
    return rel || null;
  }
  return `/${path}`;
}

/** The asset name a rendered resource link reads: the legacy assets-relative
 * name when the target lives under the graph's `assets/`, `/…` for another
 * in-graph file (page-relative hosts only), or null when no local resource can
 * be named. O(destination bytes), no I/O. */
export function resolveResourcePath(url: string, pagePath?: string | null): string | null {
  const raw = url.trim();
  if (!raw) return null;
  if (!pageRelative) return legacyAssetRelPath(raw);
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[a-z]:[\\/]/i.test(raw)) return null;
  if (/^[a-z]:[\\/]/i.test(raw) || raw.startsWith("\\\\")) return null;
  const cleaned = cleanLocalDestination(raw);
  if (!cleaned) return null;
  // A single leading slash is the vault-root spelling Obsidian authors.
  if (cleaned.startsWith("/")) {
    if (cleaned.startsWith("//")) return null;
    const target = resolveFromPageDir(cleaned.slice(1), "");
    return backendName(target);
  }
  if (!pagePath) return legacyAssetRelPath(raw);
  return backendName(resolveFromPageDir(cleaned, pagePath));
}