# OpenAI UI design tokens

Source: https://github.com/openai/apps-sdk-ui

Pinned revision: `0f00143c7a639906f1621fe58e1b6be7b5bea46d`.

`tokens.css` adapts the font families, menu dimensions and switch dimensions from
`src/styles/variables-semantic.css` and `src/styles/variables-components.css`.
The names are prefixed with `oai-`, Tailwind spacing expressions are evaluated
to pixels, and only tokens used by this application's controls are retained.
The original MIT license is included unmodified.

This is the public Apps SDK UI design system. It is not the Codex desktop UI
source code. This application keeps its existing JavaScript runtime and uses
these shared styling foundations together with the user-supplied references.
