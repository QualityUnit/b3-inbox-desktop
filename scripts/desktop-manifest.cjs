const { manifest, filename } = require('./verify-desktop.cjs')
const path = require('node:path')
manifest(path.resolve('artifacts', filename)).then((data) => process.stdout.write(data))
