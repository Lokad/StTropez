# Examples

Open the [TypeScript playground](https://lokad.github.io/StTropez/) to try the editor without
installing anything. To see how an application embeds it, start the [local server](../README.md#try-the-demo)
and open [the reference app](http://127.0.0.1:4173/reference/).

## Development routes

The development server listens on `http://127.0.0.1:4173/`. Set `STTROPEZ_PORT` to change the port.
The static site includes the playground and the keyboard check. The other routes run locally.

| Route | Purpose |
| --- | --- |
| `/` | TypeScript playground |
| `/keyboard.html` | Record keyboard and clipboard behavior on a chosen Windows layout |
| `/reference/` | [Single-file app](../examples/reference/main.ts) with saves, comparison and a local language server |
| `/hosts/plain/`, `/hosts/react/` | Shared [controller](../tests/fixtures/hosts/controller.ts), two panes, deferred saves and remount |
| `/editing/`, `/viewport/` | Input, selection, scrolling and layout |
| `/controls/` | Try the built-in language controls and line tokenizer |
| `/comparison/` | Edit the working copy or use `?mode=revisions` for two read-only revisions |
| `/protocol/` | Local JSON-RPC/WebSocket fixture |

## TypeScript demo

Choose a [sample](../examples/demo/samples.ts) to try a particular feature.

- **Shopping cart**. Change a quantity. **JavaScript** shows the compiler output. **Changes** compares
  the draft with the saved text. Press Ctrl/Cmd+S to save locally.
- **Fix a type error**. Select the misspelled property in **Problems** and apply
  **Change spelling to 'quantity'**. Inspect the edit in **Changes**.
- **Map markers**. Press Alt+I inside `marker = ""`. Choose **Circle**, switch to **Symbol** and
  pick **Bicycle**. Switch back to **Shape** and try **Square**. **Apply** writes `square/bicycle`.
  The [local provider](../examples/demo/markers.ts) supplies valid combinations.
- **Unopened files & navigation**. Press F12 to find a definition or F2 to rename a symbol.
- **Large file**. Enable **View → Minimap**, drag the marker to the middle, edit a line and undo it.
- **Host outline**. Fold a nested rule and check which lines the editor hides.

For regex replacement in Shopping cart, press the **.\*** regex toggle, find `quantity:\s*(\d+)` and
replace all with `quantity: $1 + 1`. One Undo restores both quantities.

To try conflicts, edit the same sample in two tabs and save one. In the other, **Review saved copy** lets
you keep your version or take the saved files. Identical saves preserve the peer’s Undo. **Save locally**
recreates a removed save. Each Save press captures its text, even during an earlier write. Later edits stay
dirty. Reload opens the last saved project.

The playground runs TypeScript in a browser worker locally and on Pages. The WebSocket fixture runs a
separate server.

## Host workflows

Open `/reference/` in two tabs and edit both copies of `quote.ts`. Save one, then the other. **Changes**
shows the competing copy beside your draft. Choose **Use saved copy** to adopt it or **Save reviewed
working copy** to keep your edits.

To try recovering from a lost reply, choose **Lose the next save reply** before saving.
The app has to read the stored copy to find out whether the save succeeded.

Turn off **Compare versions on write** to try storage that accepts every write. The app polls for
changes, but another tab can save between the last read and the write.

### Test the plain and React hosts

Open `/hosts/plain/` or `/hosts/react/`. Edit **Primary source**, undo from **Secondary source** and use **Toggle views**
twice to remount. Each pane keeps its selection.

To review a conflict, edit, choose **Simulate external source change**, save and **Finish save**. Choose
**Review remote source** and **Finish remote review**. To keep your copy, choose **Save reviewed source**
and **Finish save**.

### Table conversion

In **Host integrations · paste & notes**, choose **Code → Paste format → Insert example table**. Undo
removes the CSV. In a host fixture enable **Paste tables as CSV** for HTML or tab-separated tables.

## Static build and deployment

```sh
npm run build:demo
npm run preview:demo
```

Open `http://127.0.0.1:4174/StTropez/`. Set `STTROPEZ_DEMO_PORT` to change the preview port.
Stop the preview before running `npm run test:demo`, which starts its own server.
The [Pages workflow](../.github/workflows/pages.yml) deploys after CI. The compiler ships separately from
the [NuGet package](packaging.md).
