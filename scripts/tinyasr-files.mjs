import { createHash } from 'node:crypto'
import { readFileSync, lstatSync, copyFileSync, mkdirSync, constants } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = fileURLToPath(new URL('../native/speech/', import.meta.url))
export const revision = 'c2e03f26442ab2e4b9e14c3919a85eede2f86d84'
export const models = JSON.parse(readFileSync(join(root, 'models.json'), 'utf8'))
export const worker = process.platform === 'win32' ? 'b3-speech.exe' : 'b3-speech'
export const hash = (data) => createHash('sha256').update(data).digest('hex')
export function plain(path, directory = false) {
  const stat = lstatSync(path)
  if (directory ? !stat.isDirectory() : !stat.isFile())
    throw Error('Expected a regular ' + (directory ? 'directory' : 'file') + ' at ' + path)
  return path
}
export function checkDirectory(path) {
  let dir = resolve(path)
  while (dirname(dir) !== dir) {
    // System aliases on macOS, outside the application tree.
    if (process.platform !== 'darwin' || !['/var', '/tmp'].includes(dir)) plain(dir, true)
    dir = dirname(dir)
  }
}
export function regularFile(path) {
  checkDirectory(dirname(path))
  return readFileSync(plain(path))
}
export function copyRuntime(source, dest) {
  checkDirectory(dirname(dest))
  const manifest = JSON.parse(regularFile(join(source, 'manifest.json')))
  if (
    manifest.revision !== revision ||
    manifest.platform !== process.platform ||
    manifest.arch !== process.arch
  )
    throw Error('Rebuild local dictation for the target system.')
  const expected = {
    ['bin/' + worker]: hash(regularFile(join(root, 'target', 'release', worker))),
    ...Object.fromEntries(Object.values(models).map((spec) => ['models/' + spec.name, spec.sha256])),
    'NOTICES.txt': manifest.notices,
  }
  if (manifest.worker !== expected['bin/' + worker])
    throw Error('Speech worker changed. Run setup again.')
  mkdirSync(dest)
  mkdirSync(join(dest, 'bin'))
  mkdirSync(join(dest, 'models'))
  for (const [file, sha] of Object.entries(expected)) {
    const input = join(source, file)
    if (hash(regularFile(input)) !== sha) throw Error('Integrity check failed for ' + file)
    copyFileSync(input, join(dest, file), constants.COPYFILE_EXCL)
    if (hash(regularFile(join(dest, file))) !== sha) throw Error('Copy failed for ' + file)
  }
}
