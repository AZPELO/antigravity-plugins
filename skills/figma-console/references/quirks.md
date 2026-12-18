# Verified Figma MCP & Plugin API Quirks

Observed live against `figma-console-mcp` `2.5.2` / Desktop Bridge `2.5.2` on Windows (Figma Design, Starter plan). Re-check after major upstream updates.

## 1. Transport, ports & REST limits
- **Avoid running two Figma MCP plugins at once**: the Desktop Bridge scans ports `9223–9232`, and `figma-console-mcp` binds `9223` first (falling back to `9224` if occupied). Keep only one Figma MCP plugin active so `figma-console` cleanly owns port `9223`.
- `figma_get_file_data` uses the Figma REST API and frequently returns `429 Rate limit exceeded`. Use live bridge reads (`figma_execute`, `figma_get_variables`, `figma_get_design_system_summary`, `figma_search_components`) whenever connected.
- Destructive MCP tools (such as `figma_delete_variable_collection`) may block waiting for user approval. Keep calls serialized and verify `figma_get_status({ probe: true })` if a call feels sluggish.
- Only one Figma plugin can run per file at a time; never call `figma.closePlugin()` from `figma_execute`.
- **`figma_execute` default timeout is `5000ms` and returns normally**: a timeout resolves as `{ success: false, error: "Error: Execution timed out after 5000ms" }` (not a tool error). Always check `success`, pass `timeout: 20000`+ when calling `exportAsync` or running large batches, wrap scratch nodes/styles in `try { ... } finally { ... }`, and inspect `page.children` after any timeout.

## 2. Variables & tokens
- **Starter plan mode limit is non-atomic**: calling `figma_setup_design_tokens` with `> 1` mode fails with `Error: in addMode: Limited to 1 modes only` **after** creating an empty collection. Always call `figma_get_variables({ refreshCache: true })` and delete the empty collection before retrying with 1 mode.
- **DTCG aliases work in-batch**: `{primitive.amber.500}` inside `figma_setup_design_tokens` resolves to a real `VARIABLE_ALIAS` against variables created in the same call or existing local variables. `figma_export_tokens` (`css-vars`) preserves them as `var(--primitive-...)`.
- **Re-binding `setBoundVariableForPaint` with a dummy fallback**: passing `{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }` when a node is *already* bound to that same variable ID leaves the raw `{ r: 0, g: 0, b: 0 }` color in place instead of re-resolving. Always seed `paint.color` from `variable.resolveForConsumer(node).value`.
- **Opacity on a paint bound to an opaque `COLOR` variable**: Figma replaces `paint.opacity` with the variable's alpha (`1.0`), turning translucent overlays (`0.16`, `0.11`) solid. Put transparency on `node.opacity` instead (or use a color variable whose stored value has alpha, or a Paint Style).
- **Unbinding on an instance**: `instance.setBoundVariable('paddingLeft', null)` turns the padding into a literal numeric override rather than reverting to the component's token binding. Avoid setting instance padding overrides; update the component instead or re-bind to the matching variable.

## 3. Components & instances
- **Unpublished local `componentKey` causes timeout + delayed duplicate**: passing `componentKey` for a local unpublished component to `figma_instantiate_component` can hang for 15s and time out — and the plugin can still finish later, inserting a duplicate node after your retry. Pass **`nodeId` only** for unpublished local components. After any timeout, inspect `parent.children` and `page.children` (and re-check in the screenshot / `figma_audit_adherence`).
- **`autoArrange: true` / `figma_arrange_component_set` escapes `parentId`**: `figma_create_component_set(..., { autoArrange: true, parentId })` and `figma_arrange_component_set` wrap the set in a `Component Container` frame placed at the **page root** (not inside `parentId`), with `(x, y)` shifted by roughly `(-160, -140)`. Always move `arrange.containerId` / `containerId` into your section and check bounds.
- **`Component Container` uses `HUG` width**: calling `resizeWithoutConstraints` alone snaps back unless you set `container.layoutSizingHorizontal = 'FIXED'` first.
- **Resizing `HUG` variants inside a set**: widening padding on a `HUG` variant grows it rightward from `x`. Shift `variant.x -= (newWidth - oldWidth) / 2` (see `fk.recenter`) to keep it centered under matrix column headers.
- **Stale `componentId` after variant swap**: `figma_set_instance_properties` returns the *previous* variant's `componentId` even when the swap succeeds. Always verify via `await instance.getMainComponentAsync()`.
- **Property names with spaces**: keys containing spaces (e.g., `Show icon`) can be serialized with literal wrapper quotes (`"\"Show icon\""`) in tool arguments and fail to match. Prefer camelCase or single-word names (`ShowIcon`, `Label`), or call `instance.setProperties({ 'Show icon#id': false })` inside `figma_execute`.
- **`TEXT` property binding resets variant preview text**: assigning `textNode.componentPropertyReferences = { characters: 'Label#...' }` overwrites each variant's characters with the property's `defaultValue`.

## 4. Effects, gradients & fonts
- **Focus rings (`DROP_SHADOW` with `spread > 0`)**: Figma only renders `spread` on a frame/component when `clipsContent = true`.
- **Effect stacking order**: `effects[]` renders bottom-to-top (`effects[0]` is painted *behind* `effects[1]`). For an offset focus ring, put the outer colored ring (`spread: 4.5`) **first** and the inner gap ring (`spread: 2`) **second**.
- **Gradient contrast false positives in `figma_lint_design`**: the linter skips `GRADIENT_LINEAR` and checks text contrast against the ancestor solid fill (often `#FFFFFF`). Put a matching dark `SOLID` fallback paint as `paints[0]` beneath `GRADIENT_LINEAR` inside the Paint Style — it keeps both software fallback and contrast checks accurate. Still verify actual contrast against the lightest gradient stop underneath the text.
- **Normalized `gradientTransform` box**: Figma evaluates `gradientTransform` in normalized `[0,1]×[0,1]` object space. `fk.gradientTransform(deg)` is exact for `0/90/180/270°` and square nodes; on non-square rectangles, diagonal angles scale with the node's aspect ratio (e.g., `135°` always runs corner-to-corner).
- **Font style spacing varies by family**:
  - `Inter`: `Semi Bold`, `Extra Bold`, `Extra Light` (with space).
  - `Geist`, `Plus Jakarta Sans`, `DM Sans`, `IBM Plex Sans`, `JetBrains Mono`, `Manrope`, `Sora`, `Outfit`, `Roboto`, `Newsreader`: `SemiBold` (no space).
  - `Segoe UI`: `Semibold` (lowercase `b`).
  Always check via `figma.listAvailableFontsAsync()` or use `fk.loadFonts()` (which lists exact styles on failure).

## 5. SVG import & auditing
- `figma_import_svg` with `flatten: true` names the inner layer `Vector` intentionally so instance color overrides survive icon swaps. `figma_lint_design` reports that as a `designSystemIssues` `default-name` warning — keep `Vector` if you care about swap-override preservation.
- `figma_audit_adherence` flags any non-instance layer whose name matches an existing component (e.g., naming a decorative frame `Cloud` when `Probe / Icon / Cloud` exists) as `imitates-component` (error), and flags raw vectors outside components as `hand-drawn-vector`. Package reusable decorative artwork into components (`Probe / Graphic / *`) and keep gradients in Paint Styles for `100/100` adherence.
- Use a `RECTANGLE` (height `1`, `layoutSizingHorizontal = 'FILL'`) instead of an empty `FRAME` for hairline dividers to avoid `empty-container` lint info findings.
- **`figma_set_image_fill` requires raw base64**: pass plain base64 bytes WITHOUT a `data:image/png;base64,` prefix (passing a `data:` URI hangs for 60s and times out). By contrast, `figma_import_image` accepts both raw base64 and `data:` URLs.
- **Window-focus IPC tools**: `figma_list_shaders` (library shader list) and `figma_manage_dev_resources` only respond when the target Figma Desktop window is focused.
- **`figma_get_styles` vs `figma_get_text_styles`**: `figma_get_styles` queries published styles via REST and returns `0` for unpublished local styles; use `figma_get_text_styles` or `fk.indexStyles()` for live local styles.
