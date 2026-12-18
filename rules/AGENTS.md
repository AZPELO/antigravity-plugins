When working with Figma, FigJam, or Figma Slides, read the `figma-console` skill before inspecting or editing designs.

Non-negotiable Figma guardrails:
- Never call `figma.closePlugin()` from `figma_execute` (it drops Desktop Bridge).
- Never display or ask for `FIGMA_ACCESS_TOKEN` in chat (configure it in the `figma-console` plugin page).
- Prefer live Desktop Bridge reads over `figma_get_file_data` (REST hits 429 rate limits).
- Serialize writes per file, place new designs inside a Section or Frame, and verify visual changes with `figma_capture_screenshot`.
- For unpublished local components, pass only `nodeId` to `figma_instantiate_component` (passing `componentKey` can time out and still insert a delayed duplicate).
- After any timeout, failed token setup, or `figma_create_component_set(..., autoArrange: true)`, inspect the parent, page root, and variable collections before retrying.
- With `setBoundVariableForPaint`, always seed `paint.color` from `variable.resolveForConsumer(node)` and put partial transparency on `node.opacity` (not on a paint bound to an opaque color variable).
- Use no-space component property names (`ShowIcon`, `Label`) when possible and verify variant swaps with `await instance.getMainComponentAsync()`.
