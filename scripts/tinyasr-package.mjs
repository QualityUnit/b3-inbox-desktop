import { join, resolve } from 'node:path'
import { copyRuntime, plain, root } from './tinyasr-files.mjs'
if (process.env.B3_TINYASR === '1') {
  if (process.argv.length !== 3) throw Error('Specify the application resources directory')
  const resources = plain(resolve(process.argv[2]), true)
  copyRuntime(join(root, 'runtime'), join(resources, 'speech'))
}
