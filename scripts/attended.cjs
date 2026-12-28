if (process.platform === 'darwin') {
  const { execFileSync } = require('node:child_process')
  const { dirname, resolve } = require('node:path')
  const headers = resolve(dirname(process.execPath), '../include/node')
  execFileSync(
    '/usr/bin/clang++',
    [
      '-std=c++17',
      '-arch',
      process.arch === 'arm64' ? 'arm64' : 'x86_64',
      '-O2',
      '-fobjc-arc',
      '-bundle',
      '-undefined',
      'dynamic_lookup',
      '-I' + headers,
      '-framework',
      'AppKit',
      '-framework',
      'ApplicationServices',
      'native/attended.mm',
      '-o',
      'dist/attended.node',
    ],
    { stdio: 'inherit' },
  )
}
