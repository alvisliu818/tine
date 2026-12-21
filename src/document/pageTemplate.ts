import type { BlockDto, PageDto, TemplateDto } from "../types";
import { backend } from "../backend";
import { dbg } from "../debug";
import { graphMeta } from "../graphSession";
import { bindingOwner, readOwned } from "../owned";
import { reportUiFailure } from "../uiFailure";
import { prepareTemplateVars, applyTemplateVars, omitImportContentPlaceholder } from "../editor/templateVars";
import { emptyPage, seededPage } from "./convert";
import { externalTemplateBlocks } from "./externalTemplate";

/** What a not-yet-written page starts with. `preBlock` is Tine's `key::`
 *  preamble; `blocks` is the outline below it. */
export interface PageTemplateSeed {
  preBlock: string | null;
  blocks: BlockDto[];
}

/** The configured `:default-templates {:pages "Name"}` body, expanded for
 *  `pageName`, or null when no template is configured, the named template does
 *  not exist, the graph changed under the read, or the read failed. A failed
 *  read is reported (I-9) and the page opens without the template, as a page
 *  created by following a link does. One read of the template inventory per
 *  new page, which is the only time this runs. */
export async function defaultPageTemplateBlocks(pageName: string, options: { keepImportPlaceholder?: boolean } = {}): Promise<BlockDto[] | null> {
  const templateName = graphMeta()?.default_page_template;
  if (!templateName) return null;
  let blocks: BlockDto[] | null = null;
  try {
    const read = await readOwned(bindingOwner(), backend().listTemplates(templateName));
    const template = read.kind === "current" ? read.value.find((candidate) => candidate.name === templateName) : undefined;
    if (template) {
      await prepareTemplateVars();
      blocks = expandTemplateBlocks(template, pageName, options);
    }
  } catch (error) {
    // Not "no template": the user configured one and it could not be read.
    reportUiFailure("template-read", error);
  }
  return blocks;
}

/** A template's blocks as insertable page blocks: fresh ids, template variables
 * expanded for `pageName`. Shared by every path that seeds a new page, so the
 * switch-as-create path and the link-as-create path insert the same content.
 * The import-content placeholder is kept only for Markdown import. */
export function expandTemplateBlocks(template: TemplateDto, pageName: string, options: { keepImportPlaceholder?: boolean } = {}): BlockDto[] {
  const resolve = (block: BlockDto): BlockDto => ({
    id: "",
    raw: applyTemplateVars(block.raw, pageName),
    collapsed: block.collapsed,
    children: block.children.map(resolve),
  });
  const blocks = template.blocks.map(resolve);
  return options.keepImportPlaceholder ? blocks : omitImportContentPlaceholder(blocks);
}

/** The host's shared new-note template, or null when that host has none. A host
 *  without the command (an older Obsidian bridge) or a failed read leaves the
 *  page without this template; the debug log keeps it out of the UI, as before. */
async function readExternalTemplate(pageName: string): Promise<{ preBlock: string; body: string } | null | undefined> {
  try {
    const read = await readOwned(bindingOwner(), backend().externalPageTemplate(`${pageName}.md`));
    return read.kind === "current" ? read.value : null;
  } catch (error) {
    dbg(`page-template: ${String(error)}`);
  }
}

/**
 * The two templates a new Tine page starts from, merged in one read:
 *
 * - the external note template (`templates/tp-Tine新建笔记.md`, rendered by the
 *   host's Templater) supplies the Obsidian YAML properties and, when it has
 *   one, a Markdown body;
 * - Tine's `:default-templates {:pages …}` supplies the outline.
 *
 * The external body is the base and Tine's template blocks follow it, so a
 * global note template can add frontmatter/prose while a page-type template
 * still appends its own sections. `null` means neither exists.
 */
export async function pageTemplateSeed(pageName: string): Promise<PageTemplateSeed | null> {
  const [builtin, external] = await Promise.all([
    defaultPageTemplateBlocks(pageName),
    readExternalTemplate(pageName),
  ]);
  const blocks = omitImportContentPlaceholder([
    ...(external ? externalTemplateBlocks(external.body) : []),
    ...(builtin ?? []),
  ]);
  const preBlock = external?.preBlock?.replace(/\s+$/, "") || null;
  return preBlock || blocks.length ? { preBlock, blocks } : null;
}

/** A not-yet-written page: the merged template when there is one, otherwise the
 *  single empty block every new page starts with. */
export function newPageWith(name: string, kind: "journal" | "page", seed: PageTemplateSeed | null): PageDto {
  return seededPage(emptyPage(name, kind), seed);
}
