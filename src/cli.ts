#!/usr/bin/env bun

import {parseArgs} from 'node:util'

import metadata from '../package.json' with {type: 'json'}
import {parseMode, parseStrategy, parseStrength} from './lib/options.ts'

const flags = {
  help: {
    type: 'boolean',
    short: 'h',
  },
  version: {
    type: 'boolean',
    short: 'V',
  },
  verbose: {
    type: 'boolean',
    short: 'v',
  },
  target: {type: 'string'},
  mode: {type: 'string'},
  bundle: {type: 'boolean'},
  'output-folder': {type: 'string'},
  'input-file-name': {type: 'string'},
  'runtime-entry-file': {type: 'string'},
  'emit-dts': {type: 'boolean'},
  'dts-strategy': {type: 'string'},
  'dts-file-name': {type: 'string'},
  'terser-strength': {type: 'string'},
  'lax-versions': {type: 'boolean'},
  precompiled: {type: 'boolean'},
  'copy-files': {
    type: 'string',
    multiple: true,
  },
  'optimize-copied-scripts': {type: 'boolean'},
  'bun-exclusive': {type: 'boolean'},
  arch: {type: 'string'},
  platform: {type: 'string'},
} as const
const help = `bundil [target] [options]

Pack a directory, package.json or source entry as dist/<name>/<mode>.

  --target <path>                                alternative to the positional target
  --mode <production|development>                 default: production unless NODE_ENV=development
  --output-folder <path>                         base directory, relative to target (default: dist)
  --bundle                                       bundle regular dependencies
  --terser-strength <auto|true|false|aggressive|max>
  --[no-]emit-dts                                default: enabled in production
  --dts-strategy <auto|bundle|preserve>           default: bundle with a preserve fallback
  --dts-file-name <file>                         bundled root declarations (default: lib.d.ts)
  --input-file-name <file>                       fallback entry under src/ (default: main.ts)
  --runtime-entry-file <path>                    override the root JavaScript input
  --precompiled                                  keep the runtime entry at its original location
  --copy-files <path>                            include a file or directory (repeatable)
  --optimize-copied-scripts                      also minify copied JavaScript
  --no-lax-versions                              keep exact dependency versions
  --bun-exclusive                                resolve Bun exports and disable Deno branches
  --platform <name|native>  --arch <name|native>  specialize runtime platform or architecture
  -v, --verbose                                  list package files and inlined packages
  -V, --version                                  print bundil’s version
  -h, --help                                     show this help`
const run = async () => {
  const {values, positionals} = parseArgs({
    options: flags,
    allowNegative: true,
    allowPositionals: true,
  })
  const {help: showHelp, version, verbose, target, 'terser-strength': strength} = values
  if (showHelp || version) {
    console.log(showHelp ? help : metadata.version)
    return
  }
  if (positionals.length > (target === undefined ? 1 : 0)) {
    throw new Error('Expected one package target. See bundil --help.')
  }
  const {bundil} = await import('./main.ts')
  const result = await bundil({
    target: target ?? positionals[0],
    mode: parseMode(values.mode),
    outputFolder: values['output-folder'],
    bundle: values.bundle,
    terserStrength: parseStrength(strength === 'true' || strength === 'false' ? strength === 'true' : strength),
    emitDts: values['emit-dts'],
    dtsStrategy: parseStrategy(values['dts-strategy']),
    dtsFileName: values['dts-file-name'],
    inputFileName: values['input-file-name'],
    runtimeEntryFile: values['runtime-entry-file'],
    precompiled: values.precompiled,
    copyFiles: values['copy-files'],
    optimizeCopiedScripts: values['optimize-copied-scripts'],
    laxVersions: values['lax-versions'],
    bunExclusive: values['bun-exclusive'],
    platform: values.platform,
    arch: values.arch,
  })
  console.log(result.outputFolder)
  if (verbose) {
    console.log(result.files.join('\n'))
    if (result.inlinedPackages.length) {
      console.log(`inlined packages: ${result.inlinedPackages.join(', ')}`)
    }
  }
}
try {
  await run()
} catch (error) {
  console.error(Error.isError(error) ? error.message : error)
  process.exitCode = 1
}
