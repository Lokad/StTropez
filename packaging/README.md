# StTropez browser assets

StTropez is a browser code editor. Open a file in two panes, compare changes with the saved
version or connect a language server for completion and diagnostics.

[Try the playground](https://lokad.github.io/StTropez/) ·
[Embed the editor](https://github.com/Lokad/StTropez/blob/master/docs/getting-started.md) ·
[Set up MSBuild](https://github.com/Lokad/StTropez/blob/master/docs/packaging.md)

Reference `Lokad.StTropez` directly from the project that builds your frontend. The package
supplies compiled JavaScript, TypeScript declarations, CSS and a regex worker. You can use
these files without running npm or compiling TypeScript.

After restore, the MSBuild property `$(StTropezAssetRoot)` points to the asset directory in the
NuGet cache. To copy the files into your build, set `StTropezStageDirectory` to a generated directory,
run the `StTropezPrepareAssets` target and read `$(StTropezPreparedRoot)` instead.

Point TypeScript and your bundler at the same directory. Its `package.json` maps the following imports.

| Import | Asset | Purpose |
| --- | --- | --- |
| `sttropez` | `index.js`, `index.d.ts` | Headless workspace and text model |
| `sttropez/browser` | `browser/index.js`, `browser/index.d.ts` | Browser editor and controllers |
| `sttropez/protocol` | `protocol/index.js`, `protocol/index.d.ts` | JSON-RPC and LSP integration |
| `sttropez/editor.css` | `editor.css` | Scoped editor styles |
| `sttropez/regex-worker.js` | `browser/regex-worker.js` | Standalone module worker for regex find |

Load `editor.css` on every page that mounts an editor. To enable regex Find, also serve
`browser/regex-worker.js` and pass a `createWorker` function to `mountFindBar`.
Include `LICENSE.txt` and `UNICODE-LICENSE.txt` with deployed assets.
