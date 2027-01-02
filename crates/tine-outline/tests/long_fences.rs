use tine_outline::lsdoc_block_parse::{
    parse_block, parse_outline_bounded, parse_projection, parse_text_bounded, parse_untitled_block,
};

fn assert_restored_src(raw: &str, blocks: &[lsdoc::ast::Block], lang: &str, code: &str) {
    assert_eq!(blocks.len(), 2, "{blocks:?}");
    assert!(matches!(blocks[0], lsdoc::ast::Block::Bullet { .. }));
    match &blocks[1] {
        lsdoc::ast::Block::Src {
            lang: got_lang,
            code: got_code,
            span,
        } => {
            assert_eq!(got_lang, lang, "lang");
            assert_eq!(got_code, code, "code");
            assert_eq!(
                span.map(|span| span.0),
                Some(2),
                "src span starts at the fence"
            );
            assert_eq!(
                span.map(|span| span.1),
                Some(raw.len() + 2),
                "src span covers the whole fence"
            );
        }
        other => panic!("expected one Src block, got {other:?}"),
    }
}

#[test]
fn long_backtick_fence_with_inner_fence_is_one_src_block() {
    let code = "# 本地 Docker 沙箱\n\n## 增加依赖\n\n- Python：将包加入 `requirements.txt`。\n\n```bash\ndocker compose -f docker/compose.yml build sandbox-image\n\n# 临时覆盖镜像名称或构建源\nSANDBOX_IMAGE=dataagent-sandbox:dev \\\ndocker compose -f docker/compose.yml build sandbox-image\n```\n\n应用启动阶段只连接 Docker。\n";
    let raw = format!("````markdown\n{code}````");
    let blocks = parse_block(&raw, false);
    assert_restored_src(&raw, &blocks, "markdown", code);
    let projection = parse_projection(&raw, false);
    assert_eq!(
        serde_json::to_value(&blocks).unwrap(),
        serde_json::to_value(&projection.blocks).unwrap()
    );
    let document = parse_text_bounded(&raw, "md").unwrap();
    assert_eq!(document.blocks.len(), 1);
    match &document.blocks[0] {
        lsdoc::ast::Block::Src {
            lang,
            code: got_code,
            ..
        } => {
            assert_eq!(lang, "markdown");
            assert_eq!(got_code, code);
        }
        other => panic!("expected Src, got {other:?}"),
    }
    let regions = tine_outline::block_regions::parse_document(&raw, false);
    assert_eq!(
        regions.literal_blocks.len(),
        1,
        "{:?}",
        regions.literal_blocks
    );
    assert_eq!(regions.literal_blocks[0].delim_end, 4);
    assert_eq!(regions.literal_blocks[0].close_start, raw.len() - 4);
}

#[test]
fn long_fence_with_inner_fence_inside_imported_logseq_page_keeps_block_and_indentation() {
    let code = "\t  # 本地 Docker 沙箱\n\n\t  - Python：x\n\t  ```bash\n\t  echo hi\n\t  ```\n\n\t  # 临时覆盖镜像名称或构建源\n\t  body\n";
    let page = format!("- Parent\n\t- `````markdown\n{code}\t  `````\n- Next\n");
    let document = parse_text_bounded(&page, "md").unwrap();
    assert_eq!(document.blocks.len(), 4, "{:?}", document.blocks);
    assert!(matches!(document.blocks[2], lsdoc::ast::Block::Src { .. }));
    match &document.blocks[2] {
        lsdoc::ast::Block::Src {
            lang,
            code: got_code,
            ..
        } => {
            assert_eq!(lang, "markdown");
            assert_eq!(got_code, code);
        }
        _ => unreachable!(),
    }
    let headers = parse_outline_bounded(&page, "md").unwrap();
    assert_eq!(headers.len(), 3, "{headers:?}");
}

#[test]
fn long_tilde_fence_with_inner_fences_restores_exact_source() {
    let code = "intro\n\n~~~bash\necho hi\n~~~\n\noutro\n";
    let raw = format!("~~~~markdown\n{code}~~~~");
    let blocks = parse_block(&raw, false);
    assert_restored_src(&raw, &blocks, "markdown", code);
}

#[test]
fn five_marker_fence_and_inner_four_marker_line_restore_exact_source() {
    let code = "line 1\n````bash\necho four\n````\n```sh\necho three\n```\nline end\n";
    let raw = format!("`````markdown\n{code}`````");
    let blocks = parse_block(&raw, false);
    assert_restored_src(&raw, &blocks, "markdown", code);
}

#[test]
fn long_fence_with_property_like_lines_stays_code() {
    let code = "key:: literal\n```python\ntext = `a:: b`\n```\n";
    let raw = format!("````markdown\n{code}````");
    let blocks = parse_block(&raw, false);
    assert_restored_src(&raw, &blocks, "markdown", code);
}

#[test]
fn untitled_long_fence_block_restores_offsets_and_code() {
    let code = "alpha\n```bash\necho hi\n```\nomega\n";
    let raw = format!("````markdown\n{code}````");
    let blocks = parse_untitled_block(&raw, false);
    assert_restored_src(&raw, &blocks, "markdown", code);
}
