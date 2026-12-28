import { initPeer, readPeerConfig, startPeer } from './server'
process.umask(0o077)
const main = async () => {
  const config = readPeerConfig(process.env.B3_PEER_CONFIG || '')
  if (process.argv[2] === 'init') {
    console.log('Peer initialized. Certificate SHA-256', initPeer(config))
    return
  }
  if (process.argv[2] !== 'serve') throw Error('Choose init or serve.')
  const peer = await startPeer(config)
  console.log('Peer listening', peer.url, 'Certificate SHA-256', peer.pin)
  const stop = () => void peer.close().then(() => process.exit(0))
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}
main().catch(() => {
  console.error(
    'Cannot open peer. Check B3_PEER_CONFIG, TLS files, address and the initialized database.',
  )
  process.exitCode = 1
})
