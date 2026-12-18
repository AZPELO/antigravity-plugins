# Copy-Ready Figma Patterns (with `fk` prelude)

Prepend [prelude.js](../resources/prelude.js) via `figma-kit wrap script.js` or paste it before the snippet.

## 1. Fast page & variable bootstrap

```js
const page = await figma.getNodeByIdAsync('0:1');
await page.loadAsync();
const v = await fk.indexVars('My / Tokens'); // name or VariableCollectionId:...
const st = await fk.indexStyles();
const sec = fk.section(page, 'Feature · Exploration', { x: 0, y: 0, w: 1200, h: 800 });
await fk.loadFonts([
  { family: 'Inter', style: 'Regular' },
  { family: 'Inter', style: 'Semi Bold' },
]);
```

## 2. Gradient Paint Style with dark solid fallback

```js
const heroSky = st.upsertPaint('My/Hero Sky', [
  { type: 'SOLID', color: fk.hexToRgb('#10202F'), opacity: 1 },
  {
    type: 'GRADIENT_LINEAR',
    gradientTransform: fk.gradientTransform(155),
    gradientStops: [
      { position: 0, color: { ...fk.hexToRgb('#0E1E2D'), a: 1 } },
      { position: 1, color: { ...fk.hexToRgb('#254658'), a: 1 } },
    ],
  },
], 'Dark slate hero gradient with solid fallback');
await hero.setFillStyleIdAsync(heroSky.id);
```

## 3. Accessible double-offset focus ring

```js
const focusStyle = st.upsertEffect('My/Focus Ring', fk.focusRing({
  color: '#2563EB', // hex string or { r, g, b, a }
  gapColor: '#FFFFFF',
  gap: 2,
  ring: 2.5,
}), '2px offset keyboard focus ring');

focusVariant.clipsContent = true; // Required for DROP_SHADOW spread!
await focusVariant.setEffectStyleIdAsync(focusStyle.id);
```

## 4. Re-parenting `autoArrange: true` component sets

```js
const container = await figma.getNodeByIdAsync(arrangeContainerId);
sec.appendChild(container);
container.name = 'Button · Sheet';
container.layoutSizingHorizontal = 'FIXED';
container.resize(540, Math.round(container.height));
container.x = 560;
container.y = 40;
```

## 5. Widening `HUG` variants without breaking matrix alignment

```js
const set = await figma.getNodeByIdAsync(setId);
for (const variant of set.children) {
  if (variant.type !== 'COMPONENT') continue;
  fk.recenter(variant, (n) => {
    fk.padding(n, [v.get('space/md'), 12], [v.get('space/xl'), 24]);
  });
}
```

## 6. Translucent token-bound decorative shape

```js
halo.fills = fk.solid(v.get('color/icon/sun'), halo); // opaque resolved RGB
halo.opacity = 0.18; // always on node, never on a paint bound to an opaque variable
```

## 7. CSS-style Figma Grid via `figma_set_layout` + bound gaps

First call `figma_set_layout`:
```json
{
  "nodeId": "35:205",
  "mode": "GRID",
  "horizontalSizing": "FILL",
  "verticalSizing": "FIXED",
  "height": 98,
  "gap": 8,
  "grid": { "columns": "repeat(4, 1fr)", "autoRows": true, "autoFlow": true },
  "children": [
    { "nodeId": "35:206", "horizontalSizing": "FILL", "verticalSizing": "FILL" }
  ]
}
```
Then bind the grid gap variable in `figma_execute`:
```js
fk.gap(await figma.getNodeByIdAsync('35:205'), v.get('space/sm'), 8);
```
