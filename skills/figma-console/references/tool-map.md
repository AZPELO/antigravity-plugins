# Tool Decision Map (`figma-console` / `figma-console-mcp` 2.5.2)

## Dedicated MCP tool vs `figma_execute`

| Task | Preferred tool | Notes |
| --- | --- | --- |
| Check bridge health & diagnose | `figma_get_status({ probe: true })`, `figma_list_open_files`, `figma_diagnose` | Pin target with `figma_navigate({ url, lock: true })`; release with `lock: false`. |
| Inspect selection or page tree | `figma_get_selection`, `figma_execute` (`fk.snapshotPages()`) | Avoid `figma_get_file_data` while bridge is connected (REST 429). |
| Overview of tokens & components | `figma_get_design_system_summary`, `figma_search_components`, `figma_resolve_components`, `figma_get_variables` | Pass `refreshCache: true` after edits, `resolveAliases: true` for values. |
| Component & library details | `figma_get_component_details`, `figma_get_library_components`, `figma_get_library_variables`, `figma_import_library_variable` | Resolve a component set to an explicit variant before instantiating. |
| Create full token collection | `figma_setup_design_tokens` | Mode keys are **names**. Supports `{alias.path}`. Use 1 mode on Starter. |
| Add/update/delete variables | `figma_batch_create_variables`, `figma_batch_update_variables`, `figma_delete_variable_collection` | Batch tools take mode **IDs** (up to 100 items). |
| Sync tokens with codebase | `figma_export_tokens`, `figma_import_tokens` | Preview with `strategy: "dry-run"` first. Preserves CSS `var(--...)` aliases. |
| Bind spacing/radius/styles (1 node) | `figma_bind_tokens` | Expands `padding`, `paddingX`, `paddingY`, `cornerRadius` shorthands. |
| Bind solid fill/stroke (1 node) | `figma_set_fills`, `figma_set_strokes` | Pass `variableId` — resolves RGB automatically; also accepts `oklch()` / P3. |
| Set Auto Layout or CSS Grid | `figma_set_layout` | Supports `HORIZONTAL`, `VERTICAL`, `GRID` (`repeat(N, 1fr)`). |
| Import SVG, HTML, or images | `figma_import_svg`, `figma_import_html`, `figma_import_image` | Always preview with `dryRun: true` first. |
| Export renders/SVG/assets | `figma_export_assets` | Pass explicit node IDs, format, and destination. |
| Create variant set (active page) | `figma_create_component_set` | With `autoArrange: true`, re-parent `arrange.containerId` into your Section. On inactive pages, use `figma.combineAsVariants` in `figma_execute`. |
| Component properties & slots | `figma_add_component_property`, `figma_create_slot`, `figma_append_to_slot` | Prefer no-space property names (`Label`, `ShowIcon`). |
| Place component instance | `figma_instantiate_component` | **Local unpublished**: `nodeId` only. **Published library**: `componentKey` + `nodeId`. |
| Swap variant / set instance props | `figma_set_instance_properties` | Verify swap with `await instance.getMainComponentAsync()`. |
| Edit text inside an instance | `figma_set_text` | Auto-loads fonts and normalizes `SemiBold` / `Semi Bold`. |
| Batch-create frames, styles, gradients, or multi-node edits | `figma_execute` + `prelude.js` | Serialize writes per file; pass `fileKey`, `parentId`, and `timeout: 20000`+ for heavy ops. |
| Dev specs & collaboration | `figma_set_annotations`, `figma_get_annotation_categories`, `figma_get_comments`, `figma_post_comment`, `figma_manage_dev_resources` | Comments use `node_id`; annotations use `nodeId`. |
| Version history & blame | `figma_get_file_versions`, `figma_diff_versions`, `figma_blame_node`, `figma_generate_changelog` | Scope diffs by `component_ids` when possible. |
| Visual verification | `figma_capture_screenshot({ nodeId })` | Reads live plugin state; inspect offloaded PNGs via `read_file`. |
| Accessibility, DS & code audits | `figma_lint_design`, `figma_audit_adherence`, `figma_audit_component_accessibility`, `figma_audit_design_system_report`, `figma_audit_code_adherence`, `figma_scan_code_accessibility`, `figma_find_usages` | Use `maxFindings: 100`+; check `truncated`. Interactive UIs: `figma_browse_tokens`, `figma_audit_design_system`. |
| Code Connect & parity | `figma_get_code_connect_map`, `figma_generate_code_connect`, `figma_preview_code_connect`, `figma_publish_code_connect`, `figma_check_design_parity` | Always dry-run before publishing. |
| Codebase → DS extraction | `figma_ds_analyze`, `figma_ds_extract_tokens`, `figma_ds_extract_component`, `figma_ds_scaffold`, `figma_ds_verify` | Local Mode only. |
| FigJam & Slides | `figjam_generate_diagram`, `figjam_get_board_contents`, `figma_list_slides`, `figma_create_slide`, `figma_get_slide_content` | Preview FigJam diagrams with `dryRun: true`; inspect slide grid first. |
| Bridge sandbox logs | `figma_get_console_logs` | Captures Desktop Bridge sandbox output only; limit with `count` or `since`. |

## Toolset & hidden-tool notes (`2.5.2`)

- With `FIGMA_TOOLSETS=all` and `ENABLE_MCP_APPS=true` in `mcp_config.json`, `156` tools (including `figma_audit_component_accessibility`, `figma_browse_tokens`, and `figma_audit_design_system`) are exposed automatically.
- `figma_get_component_for_development_deep` is not listed as a top-level tool but is callable via `figma_call({ tool: "figma_get_component_for_development_deep", arguments: "{\"nodeId\":\"...\"}" })`. (`figma_call` only accepts non-core tools and takes `arguments` as a JSON string.)
- `figma_get_styles` reads published styles via REST (returns `0` for unpublished local styles); use `figma_get_text_styles` or `fk.indexStyles()` in `figma_execute` for live local styles.
