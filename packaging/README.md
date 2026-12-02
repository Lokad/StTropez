# StTropez browser assets

This assets-only NuGet package contains compiled ES modules, declarations, the editor stylesheet and a regex worker.

Reference `StTropez.Assets` from the frontend project. After restore, point your frontend resolver at
`StTropezAssetRoot`. To stage a copy, set `StTropezStageDirectory` to a generated directory and invoke
`StTropezPrepareAssets`. Read the resulting folder from `StTropezPreparedRoot`.

| Import | Asset | Purpose |
| --- | --- | --- |
| `sttropez` | `index.js`, `index.d.ts` | Headless workspace and text model |
| `sttropez/browser` | `browser/index.js`, `browser/index.d.ts` | Browser editor and controllers |
| `sttropez/protocol` | `protocol/index.js`, `protocol/index.d.ts` | JSON-RPC and LSP integration |
| `sttropez/editor.css` | `editor.css` | Scoped editor styles |
| `sttropez/regex-worker.js` | `browser/regex-worker.js` | Standalone module worker for regex find |

Load the stylesheet and supply a worker factory if you enable regex Find. Include `LICENSE.txt` and
`UNICODE-LICENSE.txt` with deployed assets.
