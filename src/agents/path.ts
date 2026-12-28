import type { Agent, binaries } from './catalog'
import { win32, posix } from 'node:path'

export function executablePath(
  value: string,
  name: (typeof binaries)[Agent],
  platform: NodeJS.Platform = process.platform,
) {
  if (value === name) return true
  if (/[\x00-\x1f]/.test(value)) return false
  if (platform === 'win32') {
    // Require a drive-qualified file. UNC paths and shell wrappers are not executable selections.
    return (
      /^[a-z]:[\\/]/i.test(value) &&
      !value.slice(2).includes(':') &&
      win32.basename(value).toLowerCase() === name + '.exe' &&
      !/[\\/]$/.test(value)
    )
  }
  return posix.isAbsolute(value) && value.endsWith('/' + name)
}
