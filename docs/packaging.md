# Use StTropez from NuGet

`Lokad.StTropez` contains compiled ES modules, TypeScript declarations, CSS and a worker for regex
search. Reference it directly from the project that builds your frontend. Your application can use
the files straight from the NuGet cache or copy them into a build directory.

To pin version 0.1.0, add this reference inside an `ItemGroup` and restore from a feed
that contains the package. Then [point your build at the restored assets](#use-the-restored-files).

```xml
<PackageReference Include="Lokad.StTropez" Version="[0.1.0]" />
```

## Build a local package

From the repository root, use Node.js 24 or later and the .NET 10 SDK.

```sh
npm ci
npm run pack:nuget
```

This creates `artifacts/nuget/feed/Lokad.StTropez.0.1.0.nupkg`. Restoring the package
requires no npm install or TypeScript compilation.

## Restore and stage the assets

Create a directory named `Consumer` next to the StTropez checkout and save this project as
`Consumer/Consumer.csproj`. It pins the package version and defines a target that writes
the path of the staged files to `assets-root.txt`.

```xml
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
    <EnableDefaultItems>false</EnableDefaultItems>
    <StTropezStageDirectory>$(MSBuildProjectDirectory)/obj/sttropez</StTropezStageDirectory>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Lokad.StTropez" Version="[0.1.0]" />
  </ItemGroup>
  <Target Name="PrepareFrontend" DependsOnTargets="StTropezPrepareAssets">
    <WriteLinesToFile File="$(MSBuildProjectDirectory)/assets-root.txt"
                      Lines="$(StTropezPreparedRoot)" Overwrite="true" />
  </Target>
</Project>
```

From `Consumer/`, run these commands with the .NET 10 SDK. Adjust the checkout name if necessary.

```sh
dotnet restore Consumer.csproj --source ../sttropez/artifacts/nuget/feed --packages obj/packages
dotnet msbuild Consumer.csproj -target:PrepareFrontend
```

Open `assets-root.txt`. It should point to a directory under `obj/sttropez/` containing
`index.js`, `editor.css`, `manifest.json` and the rest of the package.
NuGet caches packages by version. Keep local builds in a separate packages directory as
shown above. Use a fresh directory each time you rebuild the same version.

## Use the restored files

A direct package reference [imports the MSBuild properties and targets](https://learn.microsoft.com/en-us/nuget/concepts/msbuild-props-and-targets).
Choose the path that fits your build.

| Where your build reads the files | MSBuild property |
| --- | --- |
| NuGet cache | `$(StTropezAssetRoot)` is available after restore. |
| A generated directory | Set `StTropezStageDirectory`, run `StTropezPrepareAssets`, then read `$(StTropezPreparedRoot)`. |

The staging target works offline, skips unchanged files and names the directory after the manifest’s
SHA-256 hash. Your build can remove old directories once nothing uses them.

Point TypeScript and your bundler at the same directory. Use its `package.json` exports map or configure
matching aliases for the public imports.

```ts
export * as model from "sttropez";
export * as browser from "sttropez/browser";
export * as protocol from "sttropez/protocol";
```

Load the stylesheet on every page that mounts an editor. This example serves the asset directory at
`./sttropez/` relative to the page.

```html
<link rel="stylesheet" href="./sttropez/editor.css">
```

To enable [regex search](search.md#regular-expressions-and-worker-limits), also serve
`browser/regex-worker.js` and pass a `createWorker` function to `mountFindBar`.

## Package contents and entry points

The restored `assets/` directory and the staged copy have the same layout.

| Public import | Asset | Manifest key |
| --- | --- | --- |
| `sttropez` | `index.js` | `core` |
| `sttropez/browser` | `browser/index.js` | `browser` |
| `sttropez/protocol` | `protocol/index.js` | `protocol` |
| `sttropez/editor.css` | `editor.css` | `css` |
| `sttropez/regex-worker.js` | `browser/regex-worker.js` | `regexWorker` |

Each module entry has a matching `index.d.ts` with relative `.js` imports. Keep the relative paths of
shared ES2022 modules intact. The regex worker is a standalone module. See the [API index](api.md).

## Deploy a matching set of files

Pin the package version and use a trusted feed. Ship `LICENSE.txt` and `UNICODE-LICENSE.txt` with the
assets. Check that the JavaScript, stylesheet and worker load from the intended URLs after deployment.

`manifest.json` identifies the package version, Git commit and public entry paths.
Builds from source archives without Git metadata use `commit: null`. The `entries.types` field points
to `index.d.ts`. To verify a file, compare its size and SHA-256 hash with its entry in `assets`.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| TypeScript finds the types but the browser can’t load a module | Check the bundler aliases and URLs of imported modules. |
| Staging fails | Set `StTropezStageDirectory` to a directory reserved for generated files. |
| The app loads an older build | Check the restored package version, the path in `StTropezPreparedRoot` and your browser cache. |
| Regex Find fails after deployment | Check the worker URL and confirm that the worker and editor came from the same package. |

Run `npm run test:package` in the repository to [test a fresh consumer](testing.md#package-qualification).
