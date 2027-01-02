page-open-failed = 无法打开此页面：<code>{ $error }</code>

page-no-journals = 此图谱中没有日记。

page-no-journals-hint = 请确认打开的是 Logseq 图谱（包含 <code>journals/</code> 和 <code>pages/</code> 的文件夹）。使用 <a>{ page-ui-open-graph }</a>

page-guide-read-only = 内置指南页面，仅供阅读，不会写入你的图谱。

page-ui-could-not-load-journal-feed-it-will-retry-when = 无法加载日记列表。视图刷新时会重试。
page-ui-journal-template-not-applied = 无法将日记模板添加到今天的页面：{ $error } 日记仍会显示，但不含模板；日记刷新时会重试。

page-ui-tine-did-not-modify-the-file-try-reopening-or = Tine 未修改文件。请尝试重新打开，或检查磁盘文件。

page-ui-loading-page = 正在加载页面…

page-ui-open-graph = 打开图谱…

page-ui-rename-failed = 重命名失败：{ $value1 }
page-rename-title-identity = Q-TITLE：改写标题中的引用会改变该页面的标识。未更改任何文件。请编辑标题后重试。
page-merge-missing-name-range = F-LINK：解析器无法安全定位原文中的别名。未更改任何文件。请编辑别名的写法后重试。
page-merge-alias-owner = Q-OWNER：合并后的文本会丢失别名的属性含义。未更改任何文件。请编辑别名声明后重试。

page-ui-bundled-guide-page = 内置指南页面

page-ui-double-click-to-rename-shift-click-sidebar-ctrl-middle = 双击重命名（Shift 点击 → 侧边栏，Ctrl/中键点击 → 新标签页，Alt 点击 → 另一窗格）


page-ui-copy-the-guide-into-your-graph = 将指南复制到你的图谱
page-guide-refresh-title = 更新指南副本
page-guide-refresh-body = 这些 tine-guide/ 中的页面与内置指南不同。选择要用当前内置版本替换的页面；所选页面中的修改将丢失。
page-guide-refresh-missing = { $count } 个缺失的指南页面也会一并复制。
page-guide-refresh-replace = 替换 { $count } 个页面

page-ui-page-actions = 页面操作

page-ui-unfavorite = 取消收藏

page-ui-add-to-favorites = 添加收藏

page-ui-also-called-title = 此页面的其他名称，它们没有自己的页面。点击其中一个会打开声明它的页面。

page-ui-also-called = 别名

page-ui-alias-group-pages-title = 与此页面共享别名、并有自己内容的页面。每个链接都会打开对应的页面。

page-ui-alias-group-pages = 同一别名组中的相关页面

page-ui-tine-can-t-reproduce-this-org-file-byte-for = Tine 无法逐字节还原此 .org 文件，因此以只读方式显示，避免损坏。请在 Logseq/Emacs 中编辑。

page-ui-read-only-this-org-file-uses-a-structure-tine = 只读：此 <code>.org</code> 文件使用了 Tine 尚无法安全读写的结构，因此无法在此编辑。

page-ui-click-the-text-to-turn-it-into-an-editable = 点击文本，将其变为可编辑的块

page-ui-focus-or-create-a-trailing-block = 聚焦或创建末尾块

page-ui-click-to-continue-writing-below-this-page = 点击以在页面下方继续写作

page-ui-add-block = + 添加块

page-ui-hide-tag-table = 隐藏标签表格

page-ui-show-tagged-blocks-as-a-table = 将带标签的块显示为表格

page-ui-table = ⊞ 表格

page-ui-tag-table-couldn-t-load = 无法加载标签表格：{ $error }

page-ui-add-row = 添加 { $value1 } 行

page-ui-move-this-day-s-unfinished-tasks-to-today = 将当天的未完成任务移到今天

page-ui-carry-unfinished-tasks-today = 将未完成任务延续到今天

page-ui-to-today = 移到今天

page-ui-pull-unfinished-tasks-from-the-most-recent-day-that = 从最近有内容的一天移入未完成任务

page-ui-carry-from-previous-day = 从前一天延续

page-ui-previous = 前一天

page-ui-pull-unfinished-tasks-from-the-last-days-change-n = 从最近 { $value1 } 天移入未完成任务（可在设置中更改 N）

page-ui-carry-last-days = 延续最近 { $value1 } 天

page-ui-last-d = 最近 { $value1 } 天

page-prose-key-grammar = 键只能包含字母、数字、_、.、/ 或 -，以便 Tine 的所有读取功能都能识别。
page-prose-key-managed = “{ $key }”由 Tine 管理，无法在此设置。
page-prose-key-exists = “{ $key }”已存在，请编辑上方对应的行。

# Obsidian 属性类型徽标（`.obsidian/types.json`），以及页面头部的完整 YAML 编辑按钮。
obsidian-property-type-title = Obsidian 属性类型：{ $type }
obsidian-property-type-aliases = 别名
obsidian-property-type-checkbox = 复选框
obsidian-property-type-date = 日期
obsidian-property-type-list = 列表
obsidian-property-type-number = 数字
obsidian-property-type-tags = 标签
obsidian-property-type-text = 文本
page-properties-readonly-title = 页面属性只读（可在插件设置中关闭）
page-yaml-edit-title = 编辑当前页完整 YAML frontmatter
page-yaml-edit = 完整 YAML
# 页面标题下方的相似文档行。
page-ui-similar-pages-title = 与当前页面内容几乎重复的文件，点击链接打开该文件。
page-ui-similar-exact = 完全重复
page-ui-similar-near = 几乎重复
page-ui-similar-name = 文档名相似
page-ui-similar-exact-title = 忽略空白与大小写后内容完全相同。
page-ui-similar-topic-title = 与当前页面主题词汇相近的文件。
page-ui-similar-name-title = 与当前页面文档名相似的文档。
page-ui-similar-topic = 主题相近
page-ui-similar-open-overview = 全部相似文档
page-ui-similar-ignore = 忽略此关联
page-ui-similar-ignore-all = 全部忽略（{ $count }）
page-ui-similar-restore-ignored = 恢复已忽略（{ $count }）
page-ui-similar-ignored-list = 已忽略列表（{ $count }）
page-ui-similar-restore-one = 恢复
page-ui-similar-restore-one-title = 恢复与 { $name } 的已忽略相似关联。
page-ui-similar-restore-ignored-one-toast = 已恢复与 { $name } 的相似关联。
page-ui-similar-restore-ignored-toast = 已恢复 { $count } 条忽略的相似关联。
page-ui-similar-show-more = 展开其余 { $count } 项
page-ui-similar-show-less = 收起
page-ui-similar-compare = 并排对比这两个文件
page-ui-similar-merge = 将这篇文档合并到当前文档…
page-ui-similar-ignore-toast = 已忽略与 { $name } 的相似关联。
page-ui-similar-ignore-cluster-toast = 已忽略 { $count } 条相似文档关联。
# 引用资源的块内容下方的重复资源提示。
block-duplicate-assets-label = 重复资源
block-duplicate-assets-title = 与这个块中引用的资源内容完全相同的其他资源，点击可打开。
block-duplicate-assets-item-title = { $name } 与 { $source } 内容完全相同；点击打开此资源。
block-duplicate-assets-manage = 管理
block-duplicate-assets-manage-title = 打开「设置 › 文件」并扫描重复资源。
block-duplicate-assets-view-title = 打开「设置 › 文件」并仅显示「{ $source }」所在的重复组。
block-duplicate-assets-process-all = 全部处理
block-duplicate-assets-process-all-title = 将未引用的重复副本移入可恢复回收站，并将仍被引用的重复副本合并到当前块引用的资源，同时改写所有页面链接。
block-duplicate-assets-process-ok = 全部处理
block-duplicate-assets-process-confirm = 处理全部：将 { $trash } 个未引用副本移入可恢复回收站，并将 { $merge } 个被引用副本合并到当前块引用的资源并改写所有页面链接？
block-duplicate-assets-process-confirm-trash = 将 { $count } 个未引用重复副本移入可恢复回收站？
block-duplicate-assets-process-confirm-merge = 将 { $count } 个被引用重复副本合并到当前块引用的资源并改写所有页面链接？
block-duplicate-assets-processing = 处理中…
block-duplicate-assets-process-done = 已处理 { $count } 个重复副本，改写 { $pages } 个页面中的 { $links } 处链接。
block-duplicate-assets-trash-title = 将未被引用的重复副本 { $name } 移入回收站（可恢复）。
block-duplicate-assets-merge-title = 将 { $name } 合并到 { $source }：把所有页面链接改写为 { $source }，并把 { $name } 移入可恢复回收站。
block-duplicate-assets-ignore-title = 忽略「{ $source }」的重复资源组（在此处和设置中隐藏）
block-duplicate-assets-ignored-toast = 已忽略「{ $source }」的重复资源组。
block-duplicate-assets-more = 显示其余 { $count } 个
block-duplicate-assets-less = 收起
similar-overview-title = 相似文档
similar-overview-close = 关闭
similar-overview-loading = 正在扫描当前图谱…
similar-overview-empty = 当前图谱中没有发现相似文档。
similar-overview-search = 按页面名称筛选
similar-overview-filter = 筛选相似文档
similar-overview-filter-all = 全部
similar-overview-filter-exact = 完全重复
similar-overview-filter-near = 几乎重复
similar-overview-filter-topic = 主题相近
similar-overview-sort-label = 相似文档排序
similar-overview-mergeable-filter = 仅可合并
similar-overview-mergeable-filter-title = 仅显示全部由普通页面组成的重复组与主题对。
similar-overview-sort-default = 默认顺序
similar-overview-sort-score = 相似度最高优先
similar-overview-sort-pages = 页面最多优先
similar-overview-sort-name = 名称（A–Z）
similar-overview-no-match = 没有符合筛选条件的条目。
similar-overview-filter-partial = 已加载的结果中没有匹配项；还有更多相似文档尚未加载，请加载更多后继续筛选。
similar-overview-unloaded-hint = 搜索与筛选仅覆盖已加载的结果；还有 { $count } 项尚未加载。
similar-overview-clear-filters = 清除筛选
similar-overview-ignore-filtered = 忽略显示的项（{ $count }）
similar-overview-merge-shown = 合并显示的重复组（{ $count }）
similar-overview-clean = 清理副本
similar-overview-clean-title = 将每组其余完全相同的副本直接移入可恢复回收站（不追加正文）；仍有页面引用的副本会跳过，请改用合并并改写引用。
similar-overview-clean-shown = 清理显示的完全重复副本（{ $count }）
similar-overview-clean-single-confirm = 将保留「{ $keep }」，把 { $count } 个完全相同的副本移入回收站（不追加正文）。
similar-overview-clean-confirm = 将保留每组第一个页面，把 { $count } 个完全相同的副本移入回收站（不追加正文）。
similar-overview-clean-confirm-skipped = 另有 { $count } 个副本仍有页面引用或已不存在，将跳过。
similar-overview-clean-ok = 清理副本
similar-overview-clean-progress = 正在清理「{ $current }」（{ $done } / { $total }）…
similar-overview-clean-done = 已将 { $count } 个完全重复副本移入回收站
similar-overview-clean-skipped = 已跳过 { $count } 个仍有页面引用或已不存在的副本
similar-overview-clean-none = 没有可安全清理的副本：它们仍有页面引用或已不存在。
similar-overview-clean-flush-failed = 请先解决未保存的页面后再清理重复副本。
similar-overview-clean-failed = 清理「{ $source }」失败：{ $error }
similar-overview-filter-twin = 同名文件
similar-overview-twins-section = 同名页面文件（{ $count } 组）
similar-overview-twins-hint = 同一页面名对应多个物理文件（例如 pages/ 与子文件夹各存一份，或大小写冲突）。展开可预览内容与块数；选择一个「保留此文件」会把其余同名文件移入可恢复回收站，wiki 链接仍会打开保留的页面。
similar-overview-twins-badge = { $count } 个文件
similar-overview-twins-same = 内容完全相同
similar-overview-twins-different = 内容不同
similar-overview-twins-preview = 查看文件
similar-overview-twins-collapse = 收起
similar-overview-twins-loading = 正在读取文件内容…
similar-overview-twins-read-error = 读取文件失败：{ $error }
similar-overview-twins-block-count = { $count } 个块
similar-overview-twins-open = 打开
similar-overview-twins-keep = 保留此文件
similar-overview-twins-keep-ok = 保留并清理
similar-overview-twins-keep-confirm-same = 将保留「{ $keep }」，并把另外 { $count } 个内容相同的同名文件移入可恢复回收站。
similar-overview-twins-keep-confirm-different = 将保留「{ $keep }」，并把另外 { $count } 个同名文件移入可恢复回收站。注意：这些文件内容不同，移入回收站后其余内容将不再显示。
similar-overview-twins-progress = 正在处理「{ $current }」（{ $done } / { $total }）…
similar-overview-twins-done = 已保留「{ $keep }」，并将 { $count } 个同名文件移入回收站
similar-overview-twins-failed = 清理「{ $path }」失败：{ $reason }
similar-overview-twins-missing = 文件「{ $path }」已不存在，无法保留。
similar-overview-twins-none = 没有可清理的同名文件。
similar-overview-twins-unsupported = 当前环境不支持清理同名页面文件。
similar-overview-twins-flush-failed = 请先解决未保存的页面后再清理同名文件。
similar-overview-twins-more = 另有 { $count } 组未显示
similar-overview-twins-no-match = 没有匹配的同名页面文件。
similar-overview-merge-shown-confirm = 合并显示的 { $groups } 个重复组？每组保留第一个页面，将其余 { $pages } 个页面合并到保留页，改写所有链接，并把被合并页面移入可恢复回收站。
similar-overview-merge-shown-ok = 合并显示项
similar-overview-merge-shown-done = 已将 { $count } 个页面合并到显示重复组的保留页。
similar-overview-clusters = 重复文档
similar-overview-topics = 主题相近
similar-overview-exact = 完全相同
similar-overview-near = 几乎重复
similar-overview-more = 另有 { $count } 项未显示
similar-overview-pages-more = 显示其余 { $count } 个页面
similar-overview-pages-less = 收起
similar-overview-load-more = 加载更多
similar-overview-hint = 检测与忽略不会修改文档；合并需在预览中确认后才会写入。
similar-overview-ignore = 忽略
similar-overview-ignore-cluster = 忽略这组内的全部关联
similar-overview-all-ignored = 当前找到的相似文档已全部忽略。
similar-overview-ignored-section = 已忽略的关联（{ $count }）
similar-overview-ignored-hint = 已忽略的关联在此设备上不会显示在页面标题下方和总览中，恢复后会重新出现。
similar-overview-unignore = 恢复
similar-overview-unignore-all = 全部恢复（{ $count }）
similar-overview-unignore-filtered = 恢复显示的项（{ $count }）
similar-overview-ignored-more = 显示其余 { $count } 项
similar-overview-ignored-less = 收起
similar-overview-ignored-search = 搜索已忽略的关联
similar-overview-ignored-no-match = 没有符合搜索条件的已忽略关联。
similar-overview-restored-all-toast = 已恢复 { $count } 条忽略的关联。
similar-overview-restored-one-toast = 已恢复忽略的关联：{ $a } ↔ { $b }。
similar-overview-compare = 比对
similar-overview-back = 返回相似文档
similar-compare-title = 内容比对
similar-compare-left = 左侧页面
similar-compare-right = 右侧页面
similar-compare-swap = 交换左右
similar-compare-loading = 正在读取两篇文档…
similar-compare-missing = 无法读取其中一篇文档。
similar-compare-empty = 两篇文档都没有正文块。
similar-compare-stats = 差异块 { $diff } · 相同块 { $same }
similar-compare-no-diff = 两篇文档内容完全相同。
similar-compare-diff-only = 仅显示差异
similar-compare-show-more = 显示其余 { $count } 项
similar-compare-prev-diff = 上一个差异
similar-compare-next-diff = 下一个差异
similar-compare-diff-position = { $current } / { $total }
similar-compare-same-folded = { $count } 个相同块已折叠
similar-compare-expand = 展开
similar-compare-collapse = 收起
similar-compare-changed = 修改
similar-compare-removed = 仅左侧
similar-compare-added = 仅右侧
similar-compare-duplicate-block = 重复块
similar-compare-duplicate-partial = 部分重复
similar-compare-duplicate-fragment = 与另一页重复的内容
similar-compare-duplicate-summary = 识别重复：{ $blocks } 个重复块
similar-compare-duplicate-summary-partial = { $partial } 个块含重复内容
similar-overview-merge = 合并
similar-merge-title = 合并页面
similar-merge-keep = 保留此页
similar-merge-source = 并入保留页
similar-merge-missing = 无法读取其中一篇文档。
similar-merge-summary = 将把「{ $source }」的 { $blocks } 个正文块追加到「{ $keep }」末尾。
similar-merge-duplicate-note = 其中 { $count } 个块与保留页现有块内容相同，合并后会重复出现。
similar-merge-effect-refs = 「{ $source }」的别名和引用将改指向「{ $keep }」。
similar-merge-effect-trash = 「{ $source }」将移入可恢复回收站。
similar-merge-preview-title = 合并后正文预览
similar-merge-source-only = 仅显示来源页块
similar-merge-source-only-title = 仅影响预览：只显示从来源页追加的块，实际合并结果不变。
similar-merge-source-empty = 来源页没有可追加的正文块。
similar-merge-from-source-badge = 追加
similar-merge-duplicate-badge = 重复
similar-merge-preview-hint = 这里只预览正文块；页头属性、别名和引用由现有安全合并事务一并处理，确认前不会修改任何文档。
similar-merge-confirm = 确认合并
similar-merge-all = 合并其余 { $count } 个页面
similar-merge-confirm-all = 合并其余 { $count } 个页面
similar-merge-all-title = 将此重复组中其余页面依次合并到保留页「{ $keep }」
similar-merge-all-progress = 正在合并「{ $current }」（{ $done } / { $total }）…
similar-merge-all-done = 已合并 { $count } 个页面到「{ $keep }」
similar-merge-all-failed = 合并「{ $source }」失败：{ $error }
similar-merge-all-rolled-back = 批量合并失败，已回滚到合并前快照。
similar-overview-batch-cancel = 取消批量操作
similar-overview-batch-cancelling = 正在取消…
similar-overview-batch-cancelled = 批量操作已停止，已完成 { $count } 项。
similar-merge-confirming = 正在合并…
similar-merge-done = 已将「{ $source }」合并到「{ $keep }」
similar-merge-failed = 合并失败：{ $error }
duplicate-check-added-assets = 检测到重复资源：新增的 { $count } 组资源与已有资源内容相同。
duplicate-check-manage-assets = 管理重复资源
duplicate-check-pasted-blocks = 检测到重复文档：粘贴的连续块与「{ $name }」中的内容相同。
duplicate-check-pasted-blocks-many = 检测到重复文档：粘贴的连续块与「{ $name }」等 { $count } 个页面中的内容相同。
duplicate-check-review-pages = 查看重复文档

# 页面右键 → Git 历史弹窗
page-git-history = Git 历史
git-history-title = Git 历史 — { $name }
git-history-close = 关闭
git-history-loading = 正在加载 Git 历史…
git-history-load-error = 加载 Git 历史失败：{ $error }
git-history-unavailable = 当前图谱不在 Git 仓库中，无法查看历史。
git-history-unsupported = 当前环境不支持查看 Git 历史。
git-history-empty = 这篇文档还没有 Git 历史。
git-history-worktree = 当前（工作区）
git-history-worktree-short = 工作区
git-history-worktree-meta = 磁盘上的当前文件
git-history-versions = 版本列表
git-history-select-hint = 点击某个版本查看该次差异，或勾选任意两个版本进行对比。
git-history-toggle-version = 勾选版本「{ $version }」进行对比
git-history-deleted = （已删除）
git-history-truncated = 仅显示最近的版本。
git-history-no-pair = 请选择两个版本查看差异。
git-history-stats = 新增 { $added } 行，删除 { $removed } 行
git-history-only-changes = 仅显示差异
git-history-split-panels = 分离面板
git-history-show-more-rows = 再显示 { $count } 行
git-history-loading-version = 正在读取所选版本…
git-history-version-error = 读取该版本失败：{ $error }
git-history-same = 这两个版本内容相同。
git-history-compare-title = 版本对比

# 块右键 → 比较两个块
block-compare-title = 比较块
block-compare-close = 关闭
block-compare-left = 已选块
block-compare-right = 对比块
block-compare-modified = 已修改
block-compare-descendant-count = 含 { $count } 个后代块
block-compare-show-more = 再显示 { $count } 个块
block-compare-block-editor = 块 { $index }
block-compare-readonly = 此块所在页面只读，无法在此修改内容。
block-compare-missing = 此块已不存在。
block-compare-stats = 新增 { $added } 行，删除 { $removed } 行
block-compare-only-changes = 仅显示差异
block-compare-open-tab = 标签页打开
block-compare-open-window = 窗口打开
block-compare-missing-counterpart = 无对应块
block-compare-same = 这两个块内容相同。
block-compare-reset = 重置
block-compare-cancel = 取消
block-compare-save = 保存修改
block-compare-saved = 已保存块修改。
block-compare-content-changed = 比较期间块内容已在其他位置被修改，请关闭后重新打开比较。
block-compare-selected-toast = 已选择该块用于比较，右键其他块即可比较。
similar-merge-show-more-blocks = 再显示 { $count } 个块
