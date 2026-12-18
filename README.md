# Figma Console

Полноценный самостоятельный плагин для работы с Figma, FigJam и Figma Slides в Antigravity: локальный MCP-сервер, автономный навык со справочниками, прелюдия Plugin API, офлайн CLI-помощник и `PreToolUse`-предохранитель.

## Что внутри

- **`mcp_config.json`** — локальный MCP-сервер `figma-console` (запускает `npx --yes figma-console-mcp@latest` с `FIGMA_TOOLSETS=all`, `ENABLE_MCP_APPS=true` и `${FIGMA_ACCESS_TOKEN}` — более 150 инструментов для Design, FigJam, Slides, токенов, SVG/HTML-импорта, аудитов и Code Connect).
- **`rules/AGENTS.md`** — короткое глобальное правило с главными ограничениями Desktop Bridge и автоматическим переходом к навыку `figma-console`.
- **`hooks.json` + `hooks/figma-guard.mjs`** — лёгкий `PreToolUse`-хук (fail-open `{}`), блокирующий гарантированные ошибки до обращения к Figma (`figma.closePlugin()`, пустые/пробельные/дублирующиеся/>4 режимов в `figma_setup_design_tokens`, ключи свойств в лишних кавычках).
- **`skills/figma-console/SKILL.md`** — полный автономный рабочий процесс и справочники:
  - `references/quirks.md` — проверенные особенности `figma-console-mcp` `2.5.2` и Figma Plugin API.
  - `references/patterns.md` — готовые рецепты на базе прелюдии `fk.*`.
  - `references/tool-map.md` — карта выбора между MCP-инструментами и `figma_execute`.
- **`skills/figma-console/resources/prelude.js`** — библиотека хелперов `fk.*` для `figma_execute`.
- **`skills/figma-console/scripts/figma-kit.mjs`** — автономный Node.js CLI (WCAG `contrast --fix`, `palette-check`, `alpha`, `mix`, `rgb`, `gradient`, `check-tokens`, `svg-check`, `lint-js`, `prelude`, `wrap`).
- **`skills/figma-console/scripts/figma-kit.test.mjs`** — автотесты (`node --test`).

## Установка

1. Открой страницу плагина **Figma Console** в Antigravity, введи свой **Figma Personal Access Token** (`FIGMA_ACCESS_TOKEN`) и включи плагин.
2. Убедись, что не включён второй плагин Figma MCP (чтобы на порту `9223` работал один сервер).
3. В **Figma Desktop** запусти плагин **Figma Desktop Bridge** (`~/.figma-console-mcp/plugin/manifest.json`). Если он ещё не импортирован: **Figma Desktop → Plugins → Development → Import plugin from manifest...**.

## Требования

- Node.js 20+ (`npx`).
- Figma Desktop с запущенным плагином **Figma Desktop Bridge**.
- Figma Personal Access Token (`FIGMA_ACCESS_TOKEN`).
