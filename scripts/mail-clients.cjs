// Treat everything in the desktop package as public, including this manifest.
const fs = require('node:fs')
function clients(env) {
  if (env.B3_GOOGLE_DESKTOP_JSON)
    throw Error('Remove the Google credential export. Only public IDs may be packaged.')
  const result = {}
  if (env.B3_GOOGLE_PUBLIC_ID) {
    if (
      typeof env.B3_GOOGLE_PUBLIC_ID !== 'string' ||
      !/^\d+-[a-z0-9_-]+\.apps\.googleusercontent\.com$/i.test(env.B3_GOOGLE_PUBLIC_ID)
    )
      throw Error('Invalid Google public desktop ID.')
    result.google = env.B3_GOOGLE_PUBLIC_ID
  }
  if (env.B3_OUTLOOK_PUBLIC_ID) {
    if (
      typeof env.B3_OUTLOOK_PUBLIC_ID !== 'string' ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(env.B3_OUTLOOK_PUBLIC_ID)
    )
      throw Error('Invalid Outlook public desktop ID.')
    result.microsoft = env.B3_OUTLOOK_PUBLIC_ID
  }
  return result
}
function verifyManifest(file) {
  const raw = fs.readFileSync(file, 'utf8')
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw Error('Invalid public registration manifest.')
  }
  const allowed = clients({
    B3_GOOGLE_PUBLIC_ID: parsed?.google,
    B3_OUTLOOK_PUBLIC_ID: parsed?.microsoft,
  })
  if (JSON.stringify(allowed) !== raw) throw Error('Only public IDs may be packaged.')
}
if (require.main === module) {
  const path = 'dist/mail-clients.json'
  fs.rmSync(path, { force: true })
  fs.writeFileSync(path, JSON.stringify(clients(process.env)), { mode: 0o600, flag: 'wx' })
}
module.exports = { clients, verifyManifest }
