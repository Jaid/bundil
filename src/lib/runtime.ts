import type {Project} from './project.ts'
import type {InputOptions, Plugin} from 'rolldown'

import {dirname, isAbsolute, join, relative} from 'node:path'

import fs from 'fs-extra'
import {build} from 'rolldown'

import {minify} from './minify.ts'
import {modulePath, relativePath} from './paths.ts'
import {entryName} from './project.ts'

/** the name of the installed package that contains a module, if any */
const packageOf = (root: string, id: string) => {
  if (!isAbsolute(id)) {
    return
  }
  const segments = relativePath(root, id).split('/')
  const index = segments.lastIndexOf('node_modules')
  if (index === -1) {
    return
  }
  return segments.slice(index + 1, segments[index + 1]?.startsWith('@') ? index + 3 : index + 2).join('/')
}
/** Records every bundled package and whether the package’s own source imports it directly. */
const collectPackages = (root: string, packages: Map<string, boolean>): Plugin => {
  const owners = new Map<string, string>
  const ownerOf = (folder: string): string => {
    let owner = owners.get(folder)
    if (owner === undefined) {
      const parent = dirname(folder)
      owner = parent === folder || fs.pathExistsSync(join(folder, 'package.json')) ? folder : ownerOf(parent)
      owners.set(folder, owner)
    }
    return owner
  }
  // Files of nested workspace packages may import packages that only their own manifest declares.
  const isOwnSource = (file: string) => isAbsolute(file) && !packageOf(root, file) && !relative(root, ownerOf(dirname(file)))
  return {
    name: 'bundil:packages',
    buildEnd(error) {
      if (error) {
        return
      }
      for (const id of this.getModuleIds()) {
        const name = packageOf(root, id)
        if (!name || packages.get(name)) {
          continue
        }
        const info = this.getModuleInfo(id)
        packages.set(name, Boolean(info && (info.importers.some(isOwnSource) || info.dynamicImporters.some(isOwnSource))))
      }
    },
  }
}

export const rolldownInput = ({root, external}: Project): InputOptions => ({
  cwd: root,
  external,
  platform: 'node',
  preserveEntrySignatures: 'strict',
  onLog(level, log, handler) {
    handler(log.code === 'UNRESOLVED_IMPORT' || log.code === 'FILENAME_CONFLICT' ? 'error' : level, log)
  },
})

const writePrecompiledEntry = async (project: Project, destination: string) => {
  const {source, output} = project.entries.get('.')!
  if (!source) {
    throw new Error('Precompiled builds require a runtime entry.')
  }
  const script = await Bun.file(source).text()
  const runtimeFile = join(destination, relativePath(project.root, source))
  await Bun.write(runtimeFile, await minify(script, project.strength))
  const facade = join(destination, output)
  if (facade !== runtimeFile) {
    const specifier = JSON.stringify(modulePath(facade, runtimeFile))
    const transpiler = new Bun.Transpiler({loader: 'js'})
    const hasDefault = transpiler.scan(script).exports.includes('default')
    await Bun.write(facade, `${hasDefault ? `export {default} from ${specifier}\n` : ''}export * from ${specifier}\n`)
  }
}

/** Returns the sorted names of the packages that were bundled instead of imported at runtime. */
export const writeRuntime = async (project: Project, destination: string) => {
  const {root, manifest, options, entries, bins, production, strength} = project
  if (options.precompiled) {
    await writePrecompiledEntry(project, destination)
  }
  const input = Object.fromEntries([...options.precompiled ? [] : entries.values(), ...bins.values()].flatMap(entry => (entry.source ? [[entryName(entry.output), entry.source]] : [])))
  if (!Object.keys(input).length) {
    return []
  }
  const define: Record<string, string> = {}
  if (production) {
    define['process.env.NODE_ENV'] = '"production"'
  }
  if (options.bunExclusive) {
    define['globalThis.Deno'] = 'undefined'
  }
  if (options.platform) {
    define['process.platform'] = JSON.stringify(options.platform === 'native' ? process.platform : options.platform)
    define['process.env.GRACEFUL_FS_PLATFORM'] = define['process.platform']
  }
  if (options.arch) {
    define['process.arch'] = JSON.stringify(options.arch === 'native' ? process.arch : options.arch)
  }
  const packages = new Map<string, boolean>
  await build({
    ...rolldownInput(project),
    input,
    experimental: {importAttributes: true},
    ...options.bunExclusive ? {resolve: {conditionNames: ['bun', 'node']}} : {},
    transform: {define: {
      ...define,
      ...options.define,
    }},
    plugins: [collectPackages(root, packages), options.plugins],
    output: {
      dir: destination,
      format: 'es',
      entryFileNames: '[name].js',
      chunkFileNames: 'chunks/[name]-[hash].js',
      minify: production,
      plugins: strength ? [{
        name: 'bundil:terser',
        renderChunk: code => minify(code, strength),
      }] : [],
    },
  })
  // An undeclared package would be built in at whatever version happens to be installed.
  const undeclared = packages.entries().filter(([name, direct]) => direct && !Object.hasOwn(manifest.dependencies ?? {}, name) && !Object.hasOwn(manifest.devDependencies ?? {}, name)).map(([name]) => name).toArray()
  if (undeclared.length) {
    throw new Error(`Undeclared packages would be inlined: ${undeclared.toSorted().join(', ')}. Add them to devDependencies to inline them or to dependencies to keep them external.`)
  }
  for (const output of new Set(bins.values().map(entry => entry.output))) {
    const file = Bun.file(join(destination, output))
    const script = await file.text()
    if (!script.startsWith('#!')) {
      await Bun.write(file, `#!/usr/bin/env bun\n${script}`)
    }
    await fs.chmod(file.name!, 0o755)
  }
  return packages.keys().toArray().toSorted()
}
