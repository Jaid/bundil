import type {Manifest} from '#src/lib/types.ts'

import {expect, onTestFinished} from 'bun:test'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

import fs from 'fs-extra'
import ts from 'typescript'

export const run = async (cwd: string, args: Array<string>) => (await Bun.$`${process.execPath} ${args}`.cwd(cwd).text()).trim()
export const readManifest = async (folder: string) => await Bun.file(join(folder, 'package.json')).json() as Manifest

export const fixture = async (manifest: Partial<Manifest>, files: Record<string, string>) => {
  const temp = await fs.promises.mkdtempDisposable(join(tmpdir(), 'bundil-test-'))
  onTestFinished(() => temp.remove())
  const workspace = temp.path
  const root = join(workspace, 'project')
  const consumer = join(workspace, 'consumer')
  await fs.outputJson(join(consumer, 'package.json'), {type: 'module'})
  await fs.outputJson(join(root, 'package.json'), {
    name: 'fixture',
    version: '1.2.3',
    type: 'module',
    ...manifest,
  })
  for (const [name, content] of Object.entries(files)) {
    await Bun.write(join(root, name), content)
  }
  const install = async (folder: string) => {
    const pkg = await readManifest(folder)
    const installed = join(consumer, 'node_modules', pkg.name)
    await fs.copy(folder, installed)
    return {
      installed,
      pkg,
    }
  }
  const typecheck = async (source: string) => {
    const file = join(consumer, 'index.ts')
    await Bun.write(file, source)
    for (const module of [ts.ModuleKind.NodeNext, ts.ModuleKind.Preserve]) {
      const program = ts.createProgram([file], {
        module,
        target: ts.ScriptTarget.ESNext,
        strict: true,
        noEmit: true,
        types: [],
      })
      const errors = ts.getPreEmitDiagnostics(program).map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
      expect(errors).toEqual([])
    }
  }
  return {
    workspace,
    root,
    consumer,
    install,
    typecheck,
  }
}
