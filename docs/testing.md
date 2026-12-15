# Testing

Put each regression where its failure is observable. A stale save needs a model and a held reply. A
misplaced caret needs a browser.

## Run a focused check

Install the locked dependencies and select the affected suite.

```sh
npm ci
npm run browsers:install
node --test tests/input-context.test.ts tests/input-target.test.ts
npm run test:browsers -- --project=chromium --project=firefox --project=webkit tests/browser/input-target.spec.ts
```

The browser tests start their own server. Leave the interactive demo on a separate port.
Set `STTROPEZ_DEMO_URL` to run the static suite against a deployment.

### Checks by task

| To check | Run |
| --- | --- |
| Formatting, types, model and integration tests, library build and examples | `npm run check` |
| Handbook links, public exports and examples | `npm run check:docs` |
| Source in Chromium, Firefox and WebKit | `npm run test:browsers` |
| [Static playground](examples.md#static-build-and-deployment) | `npm run build:demo` then `npm run test:demo` |
| Demo and reference app screenshots | `npm run inspect` |
| [Typing and editing times](#measuring-an-interaction) | `npm run bench` |
| [Restored NuGet package](#package-qualification) | `npm run test:package` with the .NET 10 SDK |

### What the documentation check catches

After changing exports, run `npm run check:docs -- --write-api-index`. The check verifies the public index,
local links and anchors. API examples compile against public entries. Use `file=app.js` and
companion filenames to compile a tutorial together. Type errors cite Markdown lines. [Public index](api.md)

After changing a default binding, run `node scripts/editor-shortcuts.mjs --write`. It reads the command
registries on a mounted editor and comparison in headless Chromium with each platform setting.
Omit `--write` to compare the handbook with the current bindings. [Keyboard reference](editor.md#default-key-bindings)

## Where to put a regression test

Extend the test that already reaches the failure. Use a model test for text, history, fold mapping,
permissions or revision checks. Use a browser test for events, focus, geometry or paint.

Test workflows shared by several hosts in the plain JavaScript app. Use React for mounting and render
isolation, and a shadow root for event retargeting.

| Feature | Model tests | Browser tests |
| --- | --- | --- |
| Typing and Undo | [Input targets](../tests/input-target.test.ts), [history](../tests/history.test.ts) | [Input events](../tests/browser/input-target.spec.ts), [editing](../tests/browser/editing.spec.ts) |
| Find and replace | [Find controller](../tests/find-controller.test.ts) | [Search in an editor](../tests/browser/language-find.spec.ts) |
| Shortcuts, completion and navigation | [Keymap](../tests/editor-keymap.test.ts), [completion](../tests/completion-controller.test.ts), [navigation](../tests/navigation-controller.test.ts) | [Controls](../tests/browser/editor-controls.spec.ts), [pane attachments](../tests/browser/editor-language-attachment.spec.ts) |
| Folding and minimap | [Fold projection](../tests/folding.test.ts), [discovery](../tests/fold-discovery.test.ts) | [Disclosure and Undo](../tests/browser/folding.spec.ts), [minimap gestures and review](../tests/browser/minimap.spec.ts) |
| Pane lifetime and scroll | [Navigation history](../tests/navigation-history.test.ts) | [Remount and reveal](../tests/browser/editor-view-state.spec.ts), [viewport paint](../tests/browser/viewport-presentation.spec.ts) |
| Save and conflicts | [Save review](../tests/save-review.test.ts), [adoption and transactions](../tests/workspace-writes.test.ts) | [Competing reference-host tabs](../tests/browser/reference.spec.ts) |
| Comparison | [Baselines and reversion](../tests/comparison.test.ts) | [Review panes](../tests/browser/comparison.spec.ts) |
| Rename and code actions | [Workspace edits](../tests/lsp-workspace.test.ts) | [Rename](../tests/browser/host-lsp-rename.spec.ts), [actions](../tests/browser/host-lsp-actions.spec.ts), [built-in controls](../tests/browser/editor-controls.spec.ts) |
| Hover | [Inspection](../tests/hover-controller.test.ts) | [Hover actions](../tests/browser/editor-controls.spec.ts) |
| Clipboard | [Copy and paste edits](../tests/clipboard-edits.test.ts) | [Event delegation](../tests/browser/clipboard-delegation.spec.ts) |

CI runs the full Chromium suite. Firefox and WebKit also exercise input routing, pointer capture, text
geometry, page-local clipboard events, the minimap and built-in controls. CI checks the shortcut table against the mounted commands.

```sh
npm run test:input-browsers
```

For a race, [hold the reply](../tests/helpers/lsp-replies.ts), edit or close its target, then release it.
Assert the resulting document, selection and whether a fresh action works. For Save, check stored text and
later dirty edits. [Save retries](../tests/browser/save-conflicts.spec.ts) ·
[Remount](../tests/browser/host-attachment.spec.ts) ·
[WebSocket](../tests/browser/protocol-websocket.spec.ts)

### Fixtures and test hooks

The WebSocket fixture exercises the client against the LSP 3.17.5 reference implementation. Check back/forward cache restoration on the target device. [Fixture peer](../tests/fixtures/protocol/reference-peer.ts)

Read text from a fixture range. Inspect rendered rows for layout or color. Keep demo probes with their
scenario. Use the [fixture bundler](../tests/helpers/fixture-modules.ts) for direct source imports.
Playwright retains failure traces. Match injected errors by message and source URL.
[Browser error checks](../tests/helpers/browser-errors.ts)

### When is the editor ready for an assertion?

Use the [readiness helper](../tests/fixtures/readiness.ts) for the surface under test.

| Helper | Waits for |
| --- | --- |
| `viewportSettled` | Live viewport, no pending frame, painted revision, selections and fold generation match the view |
| `editorSettled` | Settled viewport, no captured host insertion, and finished caret and drag-scroll frames |
| `comparisonSettled` | Ready diff, settled editors and finished scroll/alignment with matching IDs when aligned. Alignment failure throws. |

Assert the actual text, selection direction and affinity. Wait separately for a required service reply,
decoration or baseline. During a thumb drag or middle edit, sample visible text beside its gutter number and
syntax on each pane. A final screenshot misses transient blanks and color flashes. Poll activity during
timing. Read retention diagnostics afterward.

## Workloads

When replaying [seeded workloads](../tests/fixtures/workloads.ts), draw random values in the same order,
map them to ranges the same way and compare with the same expected result. Vary line count, line length
and token density within the [document limit](README.md#support-matrix). `normal` supplies short source
text, `lines-100` and `lines-10000` repeat 24-unit lines, and `unicode` mixes tabs, graphemes and line
endings. For workspace tests, vary the number of open views and the rate of background updates.

Run `node scripts/benchmark-editing.mjs` to measure commands and typing. Each command runs on five
fresh Chromium pages with syntax highlighting, 40 collapsed folds and the minimap. Vertical navigation
cases include accented words and symbols. For edits that add text, start with shorter comments so the
result fits the document limit.

For whole-document indentation, comment toggles, Undo/Redo, line movement, multi-caret word deletion
and vertical navigation, check two times. The model must update within 25 ms and the first matching
editor render must occur within 33 ms. Use the best of five runs for each clock.
`artifacts/bench/editing/commands.json` records every sample.

## Unicode regeneration

Verify `<name>.txt` and `license.txt` against the [pinned inputs](../scripts/unicode-inputs.json).

```sh
node scripts/generate-unicode-fixtures.mjs /path/to/reviewed/grapheme --check
```

Omit `--check` to regenerate the character-warning ranges and compressed test fixtures. Builds use the checked-in
output.

## Measuring an interaction

For Enter handled by the editor, start at the capture phase of `keydown`. For native `insertText`,
start at the capture phase of `beforeinput`. Report the time spent in the handler separately from
the wait for the expected text, syntax colors, selection and gutter to appear together.

Say which frame checks you used to [confirm the editor was ready](#when-is-the-editor-ready-for-an-assertion).
A browser frame check can tell you when the editor updated. Measuring when the display showed that
frame requires a physical device.

| Clock | Start and finish |
| --- | --- |
| Input handler | Entry to return of one listener, including synchronous model, subscribers and browser work. `lastKeydownMs`, `lastBeforeInputMs` and `lastInputMs` belong to different events. Check the event count for a fresh sample. |
| Event observation | Capture observer to bubble observer, including other listeners. |
| Find | `FindMetrics.maxScanStepMs` is the longest synchronous scan/index step. Regex measures main-thread dispatch and indexing, excluding worker matching and transfer. `replaceTransactionMs` covers commit, notification and context refresh. |
| Comparison | `TextComparison.metrics()` reports `maxStepMs` and `totalStepMs` for controller advances. Rendering and row alignment follow separately. |
| Frame readiness | Declared input or command to a frame check that observes the required pane state. |
| Scripted action | Automation call through its readiness condition, including transport. A workflow duration covers a whole sequence. |

Elapsed time includes waits. Work units count algorithm steps. For aggregate browser work,
report the change in layout and style counters over the batch. For provider time, name the
request, transport and scheduling boundaries. Count events, transactions and UTF-16 units separately.

Run `npm run bench` for model and editing measurements. Run `npm run bench:comparison` for diff and review.
Each suite writes its report under `artifacts/bench`. For command timings alone, use
`node scripts/benchmark-editing.mjs --commands-only`.

For bulk edits, include the longest uninterrupted step. Include the service delay if the user needs the result.

Check the result before timing. Record source, lockfile, build mode, seed, corpus, machine, OS, browser,
viewport, font, load, power and raw samples. Separate cold and warm runs. Alternate comparisons on the same
machine and trace separately. Nested intervals can overlap. Report counts, maxima and nearest-rank
percentiles. Below 20 samples, label the maximum. Retain failures. Retry only with a new hypothesis and
bounded experiment.

### Measuring what stays in memory after disposal

Record the warm baseline, owners disposed and retained, and sampling time. Count surviving jobs,
subscriptions and leases immediately and after a frame. A detached pane can leave a document alive. To
measure bytes, sample heap, DOM, native buffers or process memory and record GC.

## Package qualification

Run `npm run test:package` with the .NET 10 SDK and Chromium installed. The test restores a
[local NuGet package](packaging.md), stages the assets with MSBuild, checks hashes and exports,
and compiles the reference app against the restored declarations. In Chromium it loads CSS and a font,
types into the editor and runs the packaged regex worker.

The source and deployed demos use the same browser language worker. The static walkthrough checks asset
paths, editing, review and worker retry. A separate integration test starts the Node language server and
exercises its WebSocket bridge. [Bridge interop](../tests/integration/demo-provider.test.ts)

## Native-device checklist

Open the [keyboard check](https://lokad.github.io/StTropez/keyboard.html) on the Windows session being tested.
Select its active layout and input source. Use the focus buttons to switch fields without moving their carets.
Download the JSON after the last step, or earlier to keep a partial run. It includes key and composition events,
text, selection and any differences the tester recorded. Keep browser-automation traces labeled as such.

The Windows fixtures cover Chrome, Edge and Firefox on all three layouts using USB scan codes. They include
dead keys, AltGr and a CRLF clipboard round trip between the editor and a plain text field. The keymap test
uses the recorded shortcuts. The browser input test replays editor events and compares text, selection and
fold state with the Windows results. [Captured traces](../tests/fixtures/windows-keyboard/)

Record OS, browser, keyboard layout, exact action, expected text and selection, and visible result. Keep
unavailable checks pending. [Support matrix](README.md#support-matrix)

| Equipment | Checks |
| --- | --- |
| French AZERTY, US QWERTY, US International | Typing, shortcuts, AltGr, dead-key commit/cancel, focus and read-only transitions |
| OS clipboard and menus | Cross-application formats, permissions, history, cut, copy, paste and native drag |
| Browser lifecycle | Navigation, shutdown and draft recovery. For back/forward cache, require a trusted persisted `pageshow`, the browser restoration signal and the original editor/document. Verify selection, text, Undo and services. |
| Devices and displays | Caret, fallback fonts, touch, scaling and responsiveness. Use Safari for Safari checks. |

Run browser-history tests in an isolated profile. Keep the page active inside the headless browser so frames
run. [Playwright navigation](https://playwright.dev/docs/navigations#backforward-cache-bfcache)
