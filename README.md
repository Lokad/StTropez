# StTropez

StTropez is a browser code editor written in TypeScript. It has **zero third-party runtime dependencies**.

Open a file in two panes and edits appear in both. Each pane keeps its own selection, folds and scroll
position. Compare a draft with its last saved version, undo changes across files or connect a language
server for completion and diagnostics. Your application decides how to load, save and organize files.

[Try the playground](https://lokad.github.io/StTropez/) · [Embed the editor](docs/getting-started.md) ·
[Use the NuGet package](docs/packaging.md) · [Browse the handbook](docs/README.md)

## Try the demo

In the TypeScript playground, change a quantity in **Shopping cart**.
Open **JavaScript** to see the compiler output or **Changes** to compare your edit with the saved copy.
The playground saves files in your browser and never runs the programs you edit.

To run it locally, use Node.js 24 or later from the repository root.

```sh
npm ci
npm run demo
```

Open [the playground](http://127.0.0.1:4173/) or [the reference app](http://127.0.0.1:4173/reference/).
The [reference app source](examples/reference/main.ts) shows how to edit one file, review changes,
save and connect to a language server. See [Examples](docs/examples.md) for more things to try.

## What runs in the browser?

The [Lokad.StTropez NuGet package](docs/packaging.md) contains compiled JavaScript, TypeScript
declarations, CSS and a worker for regular expressions. The browser needs no .NET runtime.

Typing, rendering and literal search run on the main thread. You can enable a dedicated Web Worker for
[regex search and replacement](docs/search.md#regular-expressions-and-worker-limits).
The demo also runs the TypeScript compiler in its own worker. The editor package includes neither
the compiler nor that worker.

Check the [support matrix](docs/README.md#support-matrix) for file sizes, keyboard layouts, language
features and what to test on your own devices.

## Contributing

`npm run check` verifies formatting and types, compiles examples, runs tests and builds the library.
See [Testing](docs/testing.md) for browser and package checks, and [Architecture](docs/architecture.md)
for the source layout and dependencies.

## License

StTropez is [MIT licensed](LICENSE.txt), copyright Lokad. Included Unicode data carries the
[Unicode License V3](licenses/Unicode-3.0.txt). Retain both notices when redistributing assets.
