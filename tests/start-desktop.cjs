// Direct Electron runs can bypass launch.cjs, or Vite can clean dist during startup.
let entry
try {
  entry = require.resolve('../dist/main.cjs')
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error
  console.error('Missing dist/main.cjs. Run npm run build before starting the desktop test.')
  require('electron').app.exit(1)
}
if (entry) require(entry)
