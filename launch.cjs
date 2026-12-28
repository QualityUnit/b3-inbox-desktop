const { spawn } = require('node:child_process')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const electron = require('electron')
const binary = process.platform === 'darwin' ? require('./scripts/mac-launcher.cjs')(electron) : electron
const proc = spawn(binary, [process.argv[2] || '.'], { env, stdio: 'inherit' })
proc.on('exit', (code) => (process.exitCode = code ?? 1))
