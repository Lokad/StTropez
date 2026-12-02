# StTropez

StTropez is a standalone TypeScript editor and workspace foundation.

- Runtime code has zero third-party dependencies. Development tools may depend on packages.
- Preferred distribution is an assets-only NuGet package. Keep the browser implementation independent of .NET; the package supplies compiled modules, declarations, CSS and build integration, without consumer-time compilation or an additional package installation.
- `src/core` is headless and must not import DOM, React, Node, networking or storage APIs.
- `src/protocol` is headless and may depend on core. Supply transport and scheduling through interfaces; keep DOM, Node and platform networking/storage APIs out of this layer. Browser transport adapters belong in `src/browser`.
- Add a public value when a host, sample or demo calls it. Export text algorithms from `sttropez` and language protocol tools from `sttropez/protocol`. Test internal helpers through their owning module.
- `src/browser` owns its DOM subtree. A host owns surrounding application UI and services.
- Follow the [React host lifecycle](docs/architecture.md#dom-and-framework-ownership). Mount with stable refs, handle commands in event handlers, and reserve effects for listener setup and cleanup.
- Keep resource identity, document revision, tab identity and view state separate. Never address delayed work by a tab's array position or by whichever editor is focused later.
- Preserve strict TypeScript and explicit lifecycle/disposal. Use immutable public snapshots and versioned transactions.
- Keep `PLAN.md`, editor comparisons and upstream references in ignored research. Tracked files use generic examples and exclude private data, endpoints, tickets and internal implementation details. Reusing code from `external/` requires explicit licensing and attribution review.
- Keep milestone logs in one folder under `artifacts/`. Delete it when the milestone closes. Preserve retained research and inputs used by tracked tooling.
- Before adding logic, search this project and relevant public references for an existing solution. Explain a deliberate new implementation where reuse conflicts with the zero-dependency requirement.
- Support documents up to 512,000 UTF-8 bytes. Keep demo samples, test documents and benchmarks inside this bound.
- Target French AZERTY, US QWERTY and US International keyboards. Support dead-key composition. Non-Latin input methods and right-to-left editing are outside scope. Built-in control text is English.
- Measure built JavaScript before compression and with gzip. Report the total and the code removed. Aliases and moving code between chunks do not count as cuts. Changing the ceiling requires owner approval.
- Reproduce a defect, vary the reproduction once, then fix and test it at its owning layer. Run the focused regression locally and report its limits. For layout, popup or shared style changes, also run the affected spec groups.
- At milestones run `npm run check` and select affected browser, package, demo and measurement checks from [Testing](docs/testing.md). CI runs full Chromium and the restored consumer. Report failed CI runs and their causes. Record pending device checks or decisions in the local roadmap.
- Keep one documentation page per contract. Explain what hosts must do and why. Change prose for a fix only if it changes the host's obligations. Use headings suited to the subject and compile TypeScript examples against public entries.
- Keep support limits in `docs/README.md` and clock definitions in `docs/testing.md`. Link to the owning page. Describe current behavior in present tense. Keep investigation notes in ignored research and use Git for change history.
- Use one statement per line and aim for 120 columns in new or edited code. Run `npm run format` for TypeScript, examples, scripts and Playwright configs. `check:format` enforces it. Measure footprint on built assets.
- On a shared desktop, keep browser automation headless or in the background. Do not activate applications, inject global input or change the OS clipboard without coordinating with the user. Keep test servers separate from the user's interactive demo server.
- Do not add a WASM compiler or runtime until a measured kernel experiment justifies it. Keep a TypeScript implementation and test semantic equivalence.
- CI deploys the demo to GitHub Pages on a qualifying push. NuGet publication requires separate owner approval.
