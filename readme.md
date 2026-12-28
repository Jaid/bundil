# bundil

Pack an ESM library into a directory you can publish to npm. Bundil runs on Bun, uses Rolldown for JavaScript and emits consumer-ready TypeScript declarations.

## Getting started

```sh
bun add --dev bundil
```

Add a build script to `package.json`:

```json
{
  "scripts": {
    "build": "bundil"
  }
}
```

Run `bun run build`. For a package named `make-argv`, the publish directory is `dist/make-argv/production/`:

```text
lib.js         ESM entry
lib.d.ts       public types (when bundled)
package.json   publish manifest
README.md      from readme.md, if present
LICENSE        from license.txt or LICENSE, if present
```

Run `bun pm pack` or `bun publish` **inside that directory**. Build scripts, development dependencies and source-only import aliases are omitted from the publish manifest. Metadata such as `sideEffects`, `engines`, `funding` and `peerDependenciesMeta` is retained. Bundil copies the `license` field only if you declare it. Exact runtime dependency versions get a caret unless you pass `--no-lax-versions`; ranges, tags and npm aliases are kept as written.

## Entry points

- `bundil` builds the current package. The optional target can be a directory, its `package.json` or a specific source file. Relative output and copy paths are resolved from the target package, regardless of the invoking directory.
- For the root entry, Bundil uses the string, `import` or `default` target from `exports`. Without `exports`, it uses `main` or looks for `src/main.ts`. A source-file target overrides the manifest. Concrete JS/TS subpath exports get their own runtime and type entries. Rolldown resolves package `imports` such as `#src/*` during the build.
- A declared `bin` is built alongside the library. Without one, `src/cli.ts` is picked up automatically. The primary executable is `cli.js`; its shebang is preserved, defaulting to `#!/usr/bin/env bun` when absent.

CLI-only packages need only a `bin` entry (or a `src/cli.ts` or `src/cli.js` file); they do not get a fabricated library export. Declaration-only packages can specify `types` or a types-only conditional export, including subpaths. They produce declaration files without JavaScript entry points.

### Expose a function at a subpath

Declare the public paths in the source `package.json`. Include `.` to keep the root import:

```json
{
  "exports": {
    ".": "./src/main.ts",
    "./integer": "./src/integer.ts"
  }
}
```

For `import hsl from 'okhsl/integer'`, `src/integer.ts` can be a single re-export from the implementation module used by the root API:

```ts
export {integer as default} from './encode.ts'
```

No extra build flags are needed. The default production build writes `./integer` into the publish manifest with its generated JavaScript and declaration targets. Consumers import the public subpath, not a file under `src/` or `dist/`.

## Dependencies

The manifest field of a package decides whether Bundil imports it at runtime or builds it into the package:

| Field | Runtime code | Publish manifest |
|---|---|---|
| `dependencies` | imported, inlined with `--bundle` | kept, removed with `--bundle` |
| `optionalDependencies`, `peerDependencies` | imported | kept |
| `devDependencies` | inlined | omitted |

Subpaths like `math/time` follow their package. To bake a package into the build, so that consumers don’t install it and its updates can’t change your package unnoticed, add it to `devDependencies`. Tree shaking keeps only what the runtime code uses. A runtime import of a package that `package.json` doesn’t declare fails the build, because it would be inlined at whatever version happens to be installed. Packages that an inlined package imports don’t need declaring.

Bundled declarations follow the same rules as runtime code, even for type-only libraries. For example, a peer dependency stays external so consumers share its type identity.

Preserved declarations keep their imports. If the published types still import a development dependency or a dependency inlined by `--bundle`, Bundil adds it to the publish manifest and warns you. This also applies when `--dts-strategy auto` falls back to preserved declarations.

## Build modes and declarations

Production is the default. `--mode development` or `NODE_ENV=development` produces a readable build with `private: true` under `dist/<name>/development/`. Rebuilding replaces only the selected package and mode.

For source builds, Terser runs in `renderChunk`, then Rolldown applies its native Oxc minifier. `--terser-strength aggressive` enables selected unsafe compressor optimizations. `max` also enables Terser’s `unsafe` option. `false` skips Terser; `auto` enables it only in production.

Declarations are generated in production by default. Bundil reads the target’s `tsconfig.json`, emits the public declaration graph with TypeScript and bundles it with `rolldown-plugin-dts`. If the bundled types fail to build or validate, `--dts-strategy auto` ships validated individual declarations instead. The manifest always points to the selected result. Use `--dts-strategy bundle` to require bundling, `--dts-strategy preserve` to keep the graph or `--no-emit-dts` to skip generation.

## Precompiled packages

Use `--precompiled` after a Vite or other multi-entry build. The runtime entry keeps its original package-relative path so its imports, workers and asset URLs still resolve. `lib.js` re-exports its names and its default export when present. Use `--copy-files` once per additional file or directory that belongs in the package.

```sh
bundil out/intermediate --precompiled --runtime-entry-file src/main.js --copy-files assets --terser-strength max --output-folder ../../dist
```

For an intermediate package that already supplies declarations and subpath exports:

```sh
bundil out/intermediate/my-lib --precompiled --runtime-entry-file src/main.js --no-emit-dts --copy-files src --copy-files assets --copy-files types --optimize-copied-scripts --mode production
```

Copied files retain their bytes by default. `--optimize-copied-scripts` applies the selected Terser strength to copied JavaScript as well. Concrete export targets must exist in the finished package.

## Library API

```ts
import bundil from 'bundil'

const {outputFolder, files, inlinedPackages, declarationStrategy} = await bundil({
  target: '../make-argv',
  mode: 'production',
  terserStrength: 'max',
})
```

`outputFolder` is absolute; `files` contains sorted package-relative paths. `inlinedPackages` lists the packages that the runtime build bundled instead of importing, including the ones that inlined packages pulled in; `--verbose` prints them too. `declarationStrategy` is `bundle`, `preserve` or `undefined` when generation was skipped. `BundilOptions` also accepts Rolldown input `plugins` and compile-time `define` replacements for the runtime build. Run `bunx bundil --help` for the CLI options. Use kebab-case for CLI flags and camelCase for API options.
