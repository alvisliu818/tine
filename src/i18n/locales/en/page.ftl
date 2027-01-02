

# Remaining interface text (GH #107). Inline code and syntax stay unchanged.
page-open-failed = Couldn't open this page: <code>{ $error }</code>
page-no-journals = No journal entries found in this graph.
# Keep the graph directory names unchanged; the link opens the graph picker.
page-no-journals-hint = Make sure you opened a Logseq graph (a folder with <code>journals/</code> + <code>pages/</code>). Use <a>{ page-ui-open-graph }</a>
page-guide-read-only = Bundled Guide page - read-only and not written to your graph.
page-ui-could-not-load-journal-feed-it-will-retry-when = Could not load journal feed. It will retry when the view refreshes.
page-ui-journal-template-not-applied = Couldn't add the journal template to today's page: { $error } Your journals are shown without it; Tine tries again when the journals refresh.
page-ui-tine-did-not-modify-the-file-try-reopening-or = Tine did not modify the file. Try reopening, or check the file on disk.
page-ui-loading-page = Loading page…
page-ui-open-graph = Open graph…
page-ui-rename-failed = Rename failed: { $value1 }
page-rename-title-identity = Q-TITLE: Rewriting a reference inside a title would change that page's identity. No files were changed. Edit the title and try again.
page-merge-missing-name-range = F-LINK: The parser could not locate an alias name safely in the original text. No files were changed. Edit the alias spelling and try again.
page-merge-alias-owner = Q-OWNER: The merged text would lose an alias's property meaning. No files were changed. Edit the alias declaration and try again.
page-ui-bundled-guide-page = Bundled Guide page
page-ui-double-click-to-rename-shift-click-sidebar-ctrl-middle = Double-click to rename (shift-click → sidebar, ctrl/middle-click → new tab, alt-click → other pane)
page-ui-copy-the-guide-into-your-graph = Copy the guide into your graph
page-guide-refresh-title = Update the Guide copy
page-guide-refresh-body = These pages in tine-guide/ differ from the bundled Guide. Select the pages to replace with the current bundled versions. Changes in selected pages will be lost.
page-guide-refresh-missing =
    { $count ->
        [one] 1 missing Guide page will also be copied.
       *[other] { NUMBER($count, useGrouping: 0) } missing Guide pages will also be copied.
    }
page-guide-refresh-replace =
    { $count ->
        [one] Replace 1 page
       *[other] Replace { NUMBER($count, useGrouping: 0) } pages
    }
page-ui-page-actions = Page actions
page-ui-unfavorite = Unfavorite
page-ui-add-to-favorites = Add to favorites
page-ui-also-called-title = Other names for this page, with no page of their own. A link to one opens the page that declares it.
page-ui-also-called = Also called
page-ui-alias-group-pages-title = Pages with their own content that share an alias with this page. Each link opens that page.
page-ui-alias-group-pages = Related pages in this alias group
page-ui-tine-can-t-reproduce-this-org-file-byte-for = Tine can't reproduce this .org file byte-for-byte, so it's shown read-only to avoid corrupting it. Edit it in Logseq/Emacs.
page-ui-read-only-this-org-file-uses-a-structure-tine = Read-only — this <code>.org</code> file uses a structure Tine can't safely round-trip yet, so it won't be edited here.
page-ui-click-the-text-to-turn-it-into-an-editable = Click the text to turn it into an editable block
page-ui-focus-or-create-a-trailing-block = Focus or create a trailing block
page-ui-click-to-continue-writing-below-this-page = Click to continue writing below this page
page-ui-add-block = + Add block
page-ui-hide-tag-table = Hide tag table
page-ui-show-tagged-blocks-as-a-table = Show tagged blocks as a table
page-ui-table = ⊞ Table
page-ui-tag-table-couldn-t-load = Tag table couldn't load: { $error }
page-ui-add-row = Add { $value1 } row
page-ui-move-this-day-s-unfinished-tasks-to-today = Move this day's unfinished tasks to today
page-ui-carry-unfinished-tasks-today = Carry unfinished tasks → today
page-ui-to-today = To today
page-ui-pull-unfinished-tasks-from-the-most-recent-day-that = Pull unfinished tasks from the most recent day that has content
page-ui-carry-from-previous-day = Carry from previous day
page-ui-previous = Previous
page-ui-pull-unfinished-tasks-from-the-last-days-change-n = Pull unfinished tasks from the last { $value1 } days (change N in Settings)
page-ui-carry-last-days = Carry last { $value1 } days
page-ui-last-d = Last { $value1 }d

page-prose-key-grammar = Keys may use only letters, numbers, _, ., / or -, so every Tine reader finds them again.
page-prose-key-managed = "{ $key }" is managed by Tine and cannot be set here.
page-prose-key-exists = "{ $key }" already exists; edit its row above.

# The Obsidian property type badge (`.obsidian/types.json`), and the page header's YAML editor.
obsidian-property-type-title = Obsidian property type: { $type }
obsidian-property-type-aliases = aliases
obsidian-property-type-checkbox = checkbox
obsidian-property-type-date = date
obsidian-property-type-list = list
obsidian-property-type-number = number
obsidian-property-type-tags = tags
obsidian-property-type-text = text
page-properties-readonly-title = Page properties are read-only (turn it off in the plugin settings)
page-yaml-edit-title = Edit this page's whole YAML frontmatter
page-yaml-edit = Full YAML
# The page header's similar-pages rows, directly under the page name.
page-ui-similar-pages-title = Pages whose content is nearly identical to this page. Each link opens that page.
page-ui-similar-exact = Exact duplicates
page-ui-similar-near = Nearly identical
page-ui-similar-name = Similar name
page-ui-similar-exact-title = Identical content after whitespace and case normalization.
page-ui-similar-topic-title = Pages that share the main topic words of this page.
page-ui-similar-name-title = Pages whose document name is similar to this page.
page-ui-similar-topic = Related topic
page-ui-similar-open-overview = All similar pages
page-ui-similar-ignore = Ignore this pair
page-ui-similar-ignore-all = Ignore all ({ $count })
page-ui-similar-restore-ignored = Restore ignored ({ $count })
page-ui-similar-ignored-list = Ignored list ({ $count })
page-ui-similar-restore-one = Restore
page-ui-similar-restore-one-title = Restore the ignored similarity with { $name }.
page-ui-similar-restore-ignored-one-toast = Restored similarity with { $name }.
page-ui-similar-restore-ignored-toast = Restored { $count } ignored similar-page links.
page-ui-similar-show-more = Show { $count } more
page-ui-similar-show-less = Show less
page-ui-similar-compare = Compare this pair side by side
page-ui-similar-merge = Merge this page into the current page…
page-ui-similar-ignore-toast = Ignored similarity with { $name }.
page-ui-similar-ignore-cluster-toast = Ignored { $count } similar-page links.
# Duplicate-resource hints under a block that references an asset.
block-duplicate-assets-label = Duplicate resources
block-duplicate-assets-title = Other resources whose content is identical to a resource referenced by this block. Click one to open it.
block-duplicate-assets-item-title = { $name } has the same content as { $source }. Click to open this resource.
block-duplicate-assets-manage = Manage
block-duplicate-assets-manage-title = Open Settings › Files and scan duplicate resources.
block-duplicate-assets-view-title = Open Settings › Files filtered to the duplicate group for { $source }.
block-duplicate-assets-process-all = Handle all
block-duplicate-assets-process-all-title = Move unreferenced duplicate copies to the recoverable trash and merge still-referenced copies into this block's resource, rewriting all page links.
block-duplicate-assets-process-ok = Handle all
block-duplicate-assets-process-confirm =
    Handle all { $trash ->
        [one] 1 unreferenced copy
       *[other] { $trash } unreferenced copies
    } and merge { $merge ->
        [one] 1 referenced copy
       *[other] { $merge } referenced copies
    }? Removed copies move to the recoverable trash and links in all pages are rewritten.
block-duplicate-assets-process-confirm-trash =
    Move { $count ->
        [one] 1 unreferenced duplicate copy
       *[other] { $count } unreferenced duplicate copies
    } to the recoverable trash?
block-duplicate-assets-process-confirm-merge =
    Merge { $count ->
        [one] 1 referenced duplicate copy
       *[other] { $count } referenced duplicate copies
    } into the block's resources and rewrite links in all pages?
block-duplicate-assets-processing = Handling…
block-duplicate-assets-process-done = Handled { $count } duplicate copies; rewrote { $links } links in { $pages } pages.
block-duplicate-assets-trash-title = Move the unreferenced duplicate { $name } to the recoverable trash.
block-duplicate-assets-merge-title = Merge { $name } into { $source }: rewrite all page links to { $source } and move { $name } to the recoverable trash.
block-duplicate-assets-ignore-title = Ignore the duplicate group for { $source } (hide it here and in Settings).
block-duplicate-assets-ignored-toast = Ignored the duplicate group for { $source }.
block-duplicate-assets-more = Show { $count } more
block-duplicate-assets-less = Show less
similar-overview-title = Similar pages
similar-overview-close = Close
similar-overview-loading = Scanning this graph…
similar-overview-empty = No similar pages found in this graph.
similar-overview-search = Filter by page name
similar-overview-filter = Filter similar pages
similar-overview-filter-all = All
similar-overview-filter-exact = Exact
similar-overview-filter-near = Near
similar-overview-filter-topic = Topic
similar-overview-sort-label = Sort similar pages
similar-overview-mergeable-filter = Mergeable only
similar-overview-mergeable-filter-title = Show only duplicate groups and topic pairs made entirely of ordinary pages.
similar-overview-sort-default = Default order
similar-overview-sort-score = Most similar first
similar-overview-sort-pages = Most pages first
similar-overview-sort-name = Name (A–Z)
similar-overview-no-match = No rows match this filter.
similar-overview-filter-partial = No matches in the loaded rows. More similar pages haven't been loaded yet — load more to keep searching.
similar-overview-unloaded-hint = Search and filters cover loaded rows only; { $count } more result(s) are not loaded yet.
similar-overview-clear-filters = Clear filters
similar-overview-ignore-filtered = Ignore shown ({ $count })
similar-overview-merge-shown = Merge shown groups ({ $count })
similar-overview-clean = Clean copies
similar-overview-clean-title = Move every other identical copy in these groups directly to the recoverable trash without appending body blocks. Copies that still have page backlinks are skipped; merge with reference rewriting for those instead.
similar-overview-clean-shown = Clean shown exact copies ({ $count })
similar-overview-clean-single-confirm = Keep “{ $keep }” and move the { $count } identical copies to the recoverable trash without appending their blocks.
similar-overview-clean-confirm = Keep the first page in each group and move the { $count } identical copies to the recoverable trash without appending their blocks.
similar-overview-clean-confirm-skipped = { $count } more copies are still referenced or no longer exist and will be skipped.
similar-overview-clean-ok = Clean copies
similar-overview-clean-progress = Cleaning { $current } ({ $done } / { $total })…
similar-overview-clean-done = Moved { $count } identical copies to the recoverable trash.
similar-overview-clean-skipped = Skipped { $count } copies that are still referenced or no longer exist.
similar-overview-clean-none = No copies can be cleaned safely: they are still referenced or no longer exist.
similar-overview-clean-flush-failed = Resolve unsaved pages before cleaning duplicate copies.
similar-overview-clean-failed = Cleanup failed for { $source }: { $error }
similar-overview-filter-twin = Same-name files
similar-overview-twins-section = Same-name page files ({ $count } groups)
similar-overview-twins-hint = One page name maps to several physical files (for example a copy under pages/ and a subfolder, or a case collision). Expand to preview contents and block counts; choosing “Keep this file” moves the other files to the recoverable trash, and wiki links still open the kept page.
similar-overview-twins-badge = { $count } files
similar-overview-twins-same = Identical content
similar-overview-twins-different = Different content
similar-overview-twins-preview = View files
similar-overview-twins-collapse = Collapse
similar-overview-twins-loading = Reading file contents…
similar-overview-twins-read-error = Could not read file: { $error }
similar-overview-twins-block-count = { $count } blocks
similar-overview-twins-open = Open
similar-overview-twins-keep = Keep this file
similar-overview-twins-keep-ok = Keep and clean
similar-overview-twins-keep-confirm-same = Keep “{ $keep }” and move the other { $count } identical same-name files to the recoverable trash.
similar-overview-twins-keep-confirm-different = Keep “{ $keep }” and move the other { $count } same-name files to the recoverable trash. Warning: their contents differ, so the removed content will no longer be shown.
similar-overview-twins-progress = Handling { $current } ({ $done } / { $total })…
similar-overview-twins-done = Kept “{ $keep }” and moved { $count } same-name files to the trash.
similar-overview-twins-failed = Cleanup failed for { $path }: { $reason }
similar-overview-twins-missing = File “{ $path }” no longer exists, so it cannot be kept.
similar-overview-twins-none = No same-name files can be cleaned.
similar-overview-twins-unsupported = Cleaning same-name page files is not supported in this environment.
similar-overview-twins-flush-failed = Resolve unsaved pages before cleaning same-name files.
similar-overview-twins-more = { $count } more groups not shown
similar-overview-twins-no-match = No matching same-name page files.
similar-overview-merge-shown-confirm = Merge the { $groups } shown duplicate groups? The first page in each group is kept; the other { $pages } pages are merged into it, links are rewritten, and merged pages move to the recoverable trash.
similar-overview-merge-shown-ok = Merge shown
similar-overview-merge-shown-done = { $count ->
    [one] Merged 1 page into the kept pages of the shown duplicate groups.
   *[other] Merged { NUMBER($count, useGrouping: 0) } pages into the kept pages of the shown duplicate groups.
}
similar-overview-clusters = Duplicate groups
similar-overview-topics = Related topics
similar-overview-exact = Identical
similar-overview-near = Nearly identical
similar-overview-more = { $count } more not shown
similar-overview-pages-more = Show { $count } more pages
similar-overview-pages-less = Show less
similar-overview-load-more = Show more
similar-overview-hint = Detection and ignoring never change pages; merging writes only after you confirm its preview.
similar-overview-ignore = Ignore
similar-overview-ignore-cluster = Ignore every pair in this group
similar-overview-all-ignored = All found similarities are currently ignored.
similar-overview-ignored-section = Ignored pairs ({ $count })
similar-overview-ignored-hint = Ignored pairs stay hidden in the page header and in this overview on this device until you restore them.
similar-overview-unignore = Restore
similar-overview-unignore-all = Restore all ({ $count })
similar-overview-unignore-filtered = Restore shown ({ $count })
similar-overview-ignored-more = Show remaining { $count }
similar-overview-ignored-less = Show less
similar-overview-ignored-search = Search ignored pairs
similar-overview-ignored-no-match = No ignored pairs match this search.
similar-overview-restored-all-toast = Restored { $count } ignored pairs.
similar-overview-restored-one-toast = Restored ignored pair: { $a } ↔ { $b }
similar-overview-compare = Compare
similar-overview-back = Back to similar pages
similar-compare-title = Compare pages
similar-compare-left = Left page
similar-compare-right = Right page
similar-compare-swap = Swap sides
similar-compare-loading = Loading both pages…
similar-compare-missing = Could not read one of these pages.
similar-compare-empty = Both pages have no body blocks.
similar-compare-stats = { $diff } differing blocks · { $same } identical blocks
similar-compare-no-diff = The page contents are identical.
similar-compare-diff-only = Differences only
similar-compare-show-more = Show { $count } more
similar-compare-prev-diff = Previous difference
similar-compare-next-diff = Next difference
similar-compare-diff-position = { $current } / { $total }
similar-compare-same-folded = { $count } identical blocks folded
similar-compare-expand = Show
similar-compare-collapse = Hide
similar-compare-changed = Changed
similar-compare-removed = Only on the left
similar-compare-added = Only on the right
similar-compare-duplicate-block = Duplicate block
similar-compare-duplicate-partial = Partially duplicated
similar-compare-duplicate-fragment = Content also found on the other page
similar-compare-duplicate-summary = Recognized duplicates: { $blocks } duplicate blocks
similar-compare-duplicate-summary-partial = { $partial } blocks contain duplicated content
similar-overview-merge = Merge
similar-merge-title = Merge pages
similar-merge-keep = Keep this page
similar-merge-source = Merge into it
similar-merge-missing = Could not read one of these pages.
similar-merge-summary = { $source } will have its { $blocks } body blocks appended after { $keep }.
similar-merge-duplicate-note = { $count } of those blocks match blocks already in the kept page and will appear twice.
similar-merge-effect-refs = Aliases and references to { $source } will point to { $keep } instead.
similar-merge-effect-trash = { $source } will be moved to the recoverable trash.
similar-merge-preview-title = Merged body preview
similar-merge-source-only = Only source blocks
similar-merge-source-only-title = Preview only: show blocks appended from the source page. The confirmed merge is unchanged.
similar-merge-source-empty = The source page has no body blocks to append.
similar-merge-from-source-badge = Appended
similar-merge-duplicate-badge = Duplicate
similar-merge-preview-hint = Body preview only. Page properties, aliases and references are merged by the existing safe merge transaction; nothing changes until you confirm.
similar-merge-confirm = Confirm merge
similar-merge-all = Merge remaining { $count } pages
similar-merge-confirm-all = Merge remaining { $count } pages
similar-merge-all-title = Merge every other page in this duplicate group into { $keep }, one after another
similar-merge-all-progress = Merging { $current } ({ $done } / { $total })…
similar-merge-all-done = { $count ->
    [one] Merged 1 page into { $keep }
   *[other] Merged { NUMBER($count, useGrouping: 0) } pages into { $keep }
}
similar-merge-all-failed = Merge failed for { $source }: { $error }
similar-merge-all-rolled-back = The batch failed; all merged pages were rolled back to the pre-batch snapshot.
similar-overview-batch-cancel = Cancel batch
similar-overview-batch-cancelling = Cancelling…
similar-overview-batch-cancelled = Batch stopped after { $count } completed items.
similar-merge-confirming = Merging…
similar-merge-done = Merged { $source } into { $keep }
similar-merge-failed = Merge failed: { $error }
duplicate-check-added-assets = Duplicate resources found: newly added resource groups matching existing content: { $count }.
duplicate-check-manage-assets = Manage duplicate resources
duplicate-check-pasted-blocks = Duplicate document found: the pasted consecutive blocks match content in “{ $name }”.
duplicate-check-pasted-blocks-many = Duplicate documents found: the pasted consecutive blocks match content in “{ $name }” and { $count } pages in total.
duplicate-check-review-pages = View similar documents

# Page right-click → Git history dialog.
page-git-history = Git history
git-history-title = Git history — { $name }
git-history-close = Close
git-history-loading = Loading Git history…
git-history-load-error = Couldn't load Git history: { $error }
git-history-unavailable = This graph is not in a Git repository, so there is no history to show.
git-history-unsupported = Git history is not available in this environment.
git-history-empty = No Git history was found for this page yet.
git-history-worktree = Working tree (current)
git-history-worktree-short = working tree
git-history-worktree-meta = Current file on disk
git-history-versions = Versions
git-history-select-hint = Click a version to see its changes, or check any two versions to compare them.
git-history-toggle-version = Select { $version } for comparison
git-history-deleted = (deleted)
git-history-truncated = Only the most recent versions are shown.
git-history-no-pair = Select two versions to compare their differences.
git-history-stats = +{ $added } added, -{ $removed } removed
git-history-only-changes = Only differences
git-history-split-panels = Split panels
git-history-show-more-rows = Show { $count } more lines
git-history-loading-version = Loading the selected versions…
git-history-version-error = Couldn't load this version: { $error }
git-history-same = No differences between these two versions.
git-history-compare-title = Version comparison

# Block context menu → compare two blocks.
block-compare-title = Compare blocks
block-compare-close = Close
block-compare-left = Selected block
block-compare-right = Compared block
block-compare-modified = Modified
block-compare-descendant-count = { $count } descendants
block-compare-show-more = Show { $count } more blocks
block-compare-block-editor = Block { $index }
block-compare-readonly = This block's page is read-only; its content can't be edited here.
block-compare-missing = This block no longer exists.
block-compare-stats = +{ $added } added, -{ $removed } removed
block-compare-only-changes = Only differences
block-compare-open-tab = Open in tab
block-compare-open-window = Open in window
block-compare-missing-counterpart = No matching block
block-compare-same = No differences between these two blocks.
block-compare-reset = Reset
block-compare-cancel = Cancel
block-compare-save = Save changes
block-compare-saved = Block changes saved.
block-compare-content-changed = A block changed elsewhere while this dialog was open. Close the dialog and compare again.
block-compare-selected-toast = Block selected for comparison. Right-click another block to compare.
similar-merge-show-more-blocks = Show { $count } more blocks
