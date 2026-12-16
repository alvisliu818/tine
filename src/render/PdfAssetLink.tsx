import { openPdf } from "../panes";
import { pdfAssetFile } from "../editor/annotation";
import { isQuickShareViewer } from "../publishedBackend";
import { ShareMedia } from "../quickShare/ShareMedia";
import { pageRelativeResourcesEnabled, resolveResourcePath } from "../resourcePath";
import { pagePathForBlock } from "../pagePathForBlock";
import type { SpanDomAttrs } from "./spans";

/** The label is the basename; the route retains the whole path under assets/. */
export function pdfFilenameFromDest(dest: string): string {
  const path = dest.replace(/\\/g, "/");
  return path.split("/").pop() || path;
}

export function PdfAssetLink(props: { dest: string; label?: string; blockId?: string; spanAttrs?: SpanDomAttrs }) {
  if (isQuickShareViewer()) return <ShareMedia url={props.dest} label={props.label} />;
  const pagePath = pagePathForBlock(props.blockId);
  const filename = pageRelativeResourcesEnabled() && pagePath
    ? (resolveResourcePath(props.dest, pagePath) ?? pdfAssetFile(props.dest))
    : pdfAssetFile(props.dest);
  const label = props.label || pdfFilenameFromDest(props.dest);
  return <a class="external-link pdf-link" {...(props.spanAttrs ?? {})}
    onClick={(e) => { e.stopPropagation(); openPdf(filename, label); }}>📄 {label}</a>;
}
