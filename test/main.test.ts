import {expect, setDefaultTimeout, spyOn, test} from 'bun:test'
import {join, resolve} from 'node:path'

import fs from 'fs-extra'

import bundil from '#src/main.ts'

import {fixture, readManifest, run} from './fixture.ts'

setDefaultTimeout(30_000)
const cli = resolve(import.meta.dir, '../src/cli.ts')
test('packs a scoped ESM library, subpath and executable for an isolated consumer', async () => {
  const {root, consumer, install, typecheck} = await fixture({
    name: '@scope/greet',
    exports: {
      '.': {import: './lib/index.tsx'},
      './again': './lib/again.ts',
    },
    bin: './commands/greet.ts',
    imports: {'#lib/*': './lib/*'},
    scripts: {build: 'bundil'},
    files: ['lib'],
    sideEffects: false,
    license: 'Apache-2.0',
  }, {
    'lib/index.tsx': 'import style from \'./style.css\' with {type: \'text\'}\nimport {greet} from \'#lib/greet.ts\'\nexport {greet as default}\nexport const text: string = style\nexport type {Greeting} from \'#lib/greet.ts\'',
    'lib/greet.ts': 'export type Greeting = {name: string}; export const greet = ({name}: Greeting) => `Hello ${name}!`',
    'lib/again.ts': 'export {greet as default, greet as again} from \'#lib/greet.ts\'',
    'lib/style.css': 'body { color: red }',
    'commands/greet.ts': '#!/usr/bin/env node\nimport greet from \'../lib/index.tsx\'\nconsole.log(greet({name: \'CLI\'}))',
    'readme.md': '# Greet',
    'license.txt': 'Test license',
  })
  const {outputFolder} = await bundil({
    target: join(root, 'package.json'),
    mode: 'production',
    dtsFileName: 'declarations/main.d.ts',
  })
  expect(outputFolder).toEndWith('/dist/@scope/greet/production')
  const {installed, pkg} = await install(outputFolder)
  expect(pkg.types).toBe('./declarations/main.d.ts')
  expect(pkg.bin).toBe('./cli.js')
  expect(pkg.sideEffects).toBe(false)
  expect(pkg.license).toBe('Apache-2.0')
  for (const field of ['files', 'imports', 'scripts', 'devDependencies', 'private']) {
    expect(pkg).not.toHaveProperty(field)
  }
  expect(await Bun.file(join(installed, 'README.md')).text()).toBe('# Greet')
  expect(await Bun.file(join(installed, 'LICENSE')).text()).toBe('Test license')
  expect(await Bun.file(join(installed, 'cli.js')).text()).toStartWith('#!/usr/bin/env node\n')
  if (process.platform !== 'win32') {
    const stats = await fs.stat(join(installed, 'cli.js'))
    expect(stats.mode & 0o111).toBe(0o111)
  }
  expect(await run(consumer, [join(installed, 'cli.js')])).toBe('Hello CLI!')
  expect(await run(consumer, ['-e', 'import greet, {text} from \'@scope/greet\'; import subpath, {again} from \'@scope/greet/again\'; console.log(greet === subpath && subpath === again, text)'])).toBe('true body { color: red }')
  await typecheck('import greet, {type Greeting} from \'@scope/greet\'; import subpath, {again} from \'@scope/greet/again\'; const who: Greeting = {name: \'consumer\'}; const message: string = subpath(who) + again(who) + greet(who);')
})
test('matches dependency subpaths and bundles only regular dependencies on request', async () => {
  const {root, consumer, install} = await fixture({
    dependencies: {'@scope/value': '1.0.0'},
    optionalDependencies: {optional: '2.0.0-beta.1'},
    peerDependencies: {peer: '~1.2.0'},
  }, {
    'src/main.ts': 'import a from \'@scope/value/sub\'; import b from \'optional/sub\'; import c from \'peer\'; export default a + b + c',
    'node_modules/@scope/value/package.json': JSON.stringify({
      name: '@scope/value',
      type: 'module',
      exports: {'./sub': './sub.js'},
    }),
    'node_modules/@scope/value/sub.js': 'export default 1',
    'src/cli.ts': 'import n from \'./main.ts\'; console.log(n)',
  })
  for (const [name, file, value] of [['optional', 'sub', 2], ['peer', 'main', 4]] as const) {
    const folder = join(consumer, 'node_modules', name)
    await fs.outputJson(join(folder, 'package.json'), {
      type: 'module',
      exports: name === 'peer' ? './main.js' : {'./sub': './sub.js'},
    })
    await Bun.write(join(folder, `${file}.js`), `export default ${value}`)
  }
  const external = await bundil({
    target: root,
    mode: 'development',
  })
  expect(external.inlinedPackages).toEqual([])
  const manifest = await readManifest(external.outputFolder)
  expect(manifest).toMatchObject({
    private: true,
    dependencies: {'@scope/value': '^1.0.0'},
    optionalDependencies: {optional: '^2.0.0-beta.1'},
    peerDependencies: {peer: '~1.2.0'},
    bin: {fixture: './cli.js'},
  })
  expect(manifest).not.toHaveProperty('types')
  expect(await Bun.file(join(external.outputFolder, 'lib.js')).text()).toContain('@scope/value/sub')
  const bundled = await bundil({
    target: root,
    mode: 'production',
    bundle: true,
    emitDts: false,
    laxVersions: false,
  })
  expect(bundled.inlinedPackages).toEqual(['@scope/value'])
  const {installed, pkg: bundledManifest} = await install(bundled.outputFolder)
  expect(bundledManifest).not.toHaveProperty('dependencies')
  expect(bundledManifest).not.toHaveProperty('license')
  expect(bundledManifest.optionalDependencies?.optional).toBe('2.0.0-beta.1')
  expect(bundledManifest.peerDependencies?.peer).toBe('~1.2.0')
  expect(await run(consumer, [join(installed, 'cli.js')])).toBe('7')
})
test('inlines a development dependency and allows its transitive dependency only through that package', async () => {
  const {root, consumer, install, typecheck} = await fixture({devDependencies: {'@scope/curve': '1.0.0'}}, {
    'src/main.ts': 'import {curve, type Curve} from \'@scope/curve\'; export const square: Curve = curve',
    'node_modules/@scope/curve/package.json': JSON.stringify({
      name: '@scope/curve',
      dependencies: {factor: '1.0.0'},
      type: 'module',
      exports: {'.': {
        types: './main.d.ts',
        default: './main.js',
      }},
    }),
    'node_modules/@scope/curve/main.js': 'import factor from \'factor\'; export const curve = t => factor * t * t',
    'node_modules/@scope/curve/main.d.ts': 'export type Curve = (t: number) => number; export declare const curve: Curve',
    'node_modules/factor/package.json': JSON.stringify({
      name: 'factor',
      type: 'module',
      exports: './main.js',
    }),
    'node_modules/factor/main.js': 'export default 1',
  })
  const {outputFolder, inlinedPackages} = await bundil({
    target: root,
    mode: 'production',
  })
  expect(inlinedPackages).toEqual(['@scope/curve', 'factor'])
  const {pkg} = await install(outputFolder)
  expect(pkg).not.toHaveProperty('dependencies')
  expect(await run(consumer, ['-e', 'import {square} from \'fixture\'; console.log(square(3))'])).toBe('9')
  await typecheck('import {square} from \'fixture\'; const value: number = square(2);')
  using warn = spyOn(console, 'warn').mockImplementation(() => {})
  const preserved = await bundil({
    target: root,
    mode: 'production',
    dtsStrategy: 'preserve',
  })
  const manifest = await readManifest(preserved.outputFolder)
  expect(manifest.dependencies).toEqual({'@scope/curve': '^1.0.0'})
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('@scope/curve'))
  await Bun.write(join(root, 'src/main.ts'), 'export {curve} from \'@scope/curve\'; export const direct = import(\'factor\')')
  await expect(bundil({target: root})).rejects.toThrow(/undeclared.*factor/iu)
})
test.each(['bundle', 'preserve'] as const)('rewrites aliases without changing namespace or literal types with %s', async dtsStrategy => {
  const {root, install, typecheck} = await fixture({imports: {'#src/*': './src/*'}}, {
    'src/types.ts': 'export type Value<T> = {value: T}; export type Literal = \'./types.ts\'',
    'src/main.ts': 'import type {Value as Inner} from \'#src/types.ts\'; export {type Literal, type Value} from \'./types.ts\'; function api() {return 1}; namespace api {export type Value<T> = Inner<T>}; export default api',
  })
  const {outputFolder, declarationStrategy} = await bundil({
    target: root,
    mode: 'production',
    dtsStrategy,
  })
  expect(declarationStrategy).toBe(dtsStrategy)
  await install(outputFolder)
  await typecheck('import api, {type Literal, type Value} from \'fixture\'; const value: api.Value<number> = {value: api()}; const alias: Value<number> = value; const literal: Literal = \'./types.ts\';')
})
test('packages precompiled assets, subpaths and declarations through the CLI', async () => {
  const {workspace, root, consumer, install, typecheck} = await fixture({exports: {
    '.': {
      types: './types/main.d.ts',
      default: './src/entry.ts',
    },
    './extra': {
      types: './types/extra.d.ts',
      import: './src/extra.js',
    },
  }}, {
    'src/main.js': 'import value from \'../assets/value.js\'; export default value; export const named = \'named\'',
    'src/extra.js': 'export {default} from \'../assets/value.js\'',
    'assets/value.js': '// Remove this comment when optimizing.\nconst value = \'precompiled\'; export default value',
    'assets/data.bin': '\0\u{1}\u{FF}',
    'types/main.d.ts': 'export {default} from \'./extra.js\'; export declare const named: \'named\'',
    'types/extra.d.ts': 'declare const value: \'precompiled\'; export default value',
  })
  const result = await run(workspace, [
    cli,
    'project',
    '--precompiled',
    '--no-emit-dts',
    '--runtime-entry-file',
    'src/main.js',
    '--copy-files',
    'src',
    '--copy-files',
    'assets',
    '--copy-files',
    'types',
    '--optimize-copied-scripts',
    '--terser-strength',
    'aggressive',
    '--mode',
    'production',
    '--output-folder',
    '../dist',
  ])
  expect(result).toEndWith('/dist/fixture/production')
  const {installed} = await install(result)
  expect(await Bun.file(join(installed, 'assets/value.js')).text()).not.toContain('Remove this comment')
  expect(await Bun.file(join(installed, 'assets/data.bin')).bytes()).toEqual(await Bun.file(join(root, 'assets/data.bin')).bytes())
  expect(await run(consumer, ['-e', 'import value, {named} from \'fixture\'; import extra from \'fixture/extra\'; console.log(value, named, extra)'])).toBe('precompiled named precompiled')
  await typecheck('import value, {named} from \'fixture\'; import extra from \'fixture/extra\'; const values: [\'precompiled\', \'named\', \'precompiled\'] = [value, named, extra];')
})
test('rebuilds only the selected package and mode and keeps the last successful build on failure', async () => {
  const {root} = await fixture({}, {
    'src/nested/selected.ts': 'export default 42',
    'temp/keep': '',
  })
  const options = {
    target: join(root, 'src/nested/selected.ts'),
    mode: 'development',
  } as const
  const {outputFolder} = await bundil(options)
  const script = Bun.file(join(outputFolder, 'lib.js'))
  const previous = await script.text()
  await expect(bundil({
    ...options,
    copyFiles: ['../consumer/package.json'],
  })).rejects.toThrow(/inside/u)
  await Bun.write(options.target, 'import missing from \'uninstalled-package\'; export default missing')
  await expect(bundil(options)).rejects.toThrow(/uninstalled-package/u)
  expect(await script.text()).toBe(previous)
  const sibling = join(outputFolder, '../production/keep')
  await Bun.write(sibling, 'other mode')
  await Bun.write(join(outputFolder, 'obsolete.js'), '')
  await Bun.write(options.target, 'export default 84')
  const rebuilt = await bundil(options)
  expect(rebuilt.files).not.toContain('obsolete.js')
  expect(await script.text()).not.toBe(previous)
  expect(await fs.readdir(join(root, 'temp'))).toEqual(['keep'])
  expect(await Bun.file(sibling).text()).toBe('other mode')
})
test('packs a CLI-only package without inventing a runtime library export', async () => {
  const {root} = await fixture({bin: './src/main.ts'}, {
    'src/main.ts': 'console.log("CLI works")',
  })
  const {outputFolder} = await bundil({target: root})
  expect(await Bun.file(join(outputFolder, 'cli.js')).text()).toStartWith('#!/usr/bin/env bun\n')
  const manifest = await readManifest(outputFolder)
  expect(manifest.bin).toBe('./cli.js')
  expect(manifest.exports).toBeUndefined()
  expect(manifest.types).toBeUndefined()
  expect(await run(outputFolder, ['cli.js'])).toBe('CLI works')
})
test('keeps peer type identity across declaration-only exports without emitting JavaScript', async () => {
  const {root, consumer, install, typecheck} = await fixture({
    main: './legacy.js',
    peerDependencies: {'type-fest': '1.0.0'},
    exports: {
      '.': {types: './src/main.d.ts'},
      './extra': {types: './src/extra.ts'},
    },
  }, {
    'legacy.js': 'export default 0',
    'src/main.d.ts': 'export type {Id} from "type-fest"',
    'src/extra.ts': 'export type Extra = 42',
    'node_modules/type-fest/package.json': JSON.stringify({
      name: 'type-fest',
      type: 'module',
      types: './index.d.ts',
    }),
    'node_modules/type-fest/index.d.ts': 'declare const id: unique symbol; export type Id = typeof id',
  })
  const {outputFolder, files} = await bundil({
    target: root,
    dtsStrategy: 'bundle',
    bundle: true,
  })
  expect(files.some(file => file.endsWith('.js'))).toBe(false)
  await install(outputFolder)
  await fs.copy(join(root, 'node_modules/type-fest'), join(consumer, 'node_modules/type-fest'))
  await typecheck('import type {Id} from "fixture"; import type {Extra} from "fixture/extra"; declare const id: Id; const peer: import("type-fest").Id = id; const extra: Extra = 42')
})
test('falls back to preserved declarations for referenced globals alongside a CLI', async () => {
  const {root, install, typecheck} = await fixture({types: './src/index.d.ts'}, {
    'src/index.d.ts': '/// <reference path="./globals.d.ts" />\nexport declare function read(): Config',
    'src/globals.d.ts': 'interface Config {name: string}',
    'src/cli.ts': 'console.log("CLI works")',
  })
  using warn = spyOn(console, 'warn').mockImplementation(() => {})
  const {outputFolder, files, declarationStrategy} = await bundil({
    target: root,
    mode: 'production',
  })
  const {pkg} = await install(outputFolder)
  expect(pkg.bin).toMatchObject({fixture: './cli.js'})
  expect(files).not.toContain('lib.js')
  expect(declarationStrategy).toBe('preserve')
  expect(warn).toHaveBeenCalled()
  await typecheck('import type {read} from "fixture"; const config: ReturnType<typeof read> = {name: "consumer"}')
})
