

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
page-ui-similar-near = Nearly identical
page-ui-similar-exact-title = Identical content after whitespace and case normalization.
page-ui-similar-topic-title = Pages that share the main topic words of this page.
page-ui-similar-topic = Related topic
page-ui-similar-open-overview = All similar pages
similar-overview-title = Similar pages
similar-overview-close = Close
similar-overview-loading = Scanning this graph…
similar-overview-empty = No similar pages found in this graph.
similar-overview-clusters = Duplicate groups
similar-overview-topics = Related topics
similar-overview-exact = Identical
similar-overview-near = Nearly identical
similar-overview-more = { $count } more not shown
similar-overview-hint = Read-only check. Open a page to review or handle it yourself; nothing is changed here.
