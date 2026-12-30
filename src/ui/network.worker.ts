import { bundledCore } from '../knowledge/numeric'

const module = bundledCore()
const step = module && new WebAssembly.Instance(module).exports.video_budget
if (typeof step === 'function') {
  self.onmessage = ({ data: { cap, available, rtt, loss } }) => {
    const packed = step(cap, available, rtt, loss)
    self.postMessage({ bitrate: Math.floor(packed / 100) * 1000, fps: packed % 100 })
  }
  self.postMessage('ready')
} else self.postMessage('unavailable')
