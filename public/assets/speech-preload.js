// Runs in an isolated capture window. No API is exposed to page scripts.
const { ipcRenderer } = require('electron')
window.addEventListener(
  'DOMContentLoaded',
  async () => {
    const fail = () => ipcRenderer.send('speech:failed')
    try {
      const context = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' })
      if (context.sampleRate !== 16000) throw Error()
      const source = `
      class Frames extends AudioWorkletProcessor {
        constructor() {super(); this.frame=new Int16Array(320); this.used=0}
        process(inputs) {
          const samples=inputs[0]?.[0]
          if(samples)for(const sample of samples){
            this.frame[this.used++]=Math.max(-32768,Math.min(32767,Math.round(sample*32768)))
            if(this.used===320){
              this.port.postMessage(new Uint8Array(this.frame.buffer))
              this.used=0
            }
          }
          return true
        }
      }
      registerProcessor('frames',Frames)
    `
      const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
      try {
        await context.audioWorklet.addModule(url)
      } finally {
        URL.revokeObjectURL(url)
      }
      const recorder = new AudioWorkletNode(context, 'frames', {
        channelCount: 1,
        channelCountMode: 'explicit',
      })
      recorder.onprocessorerror = fail
      recorder.port.onmessage = (e) => ipcRenderer.send('speech:pcm', e.data)
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1 },
        video: false,
      })
      stream.getAudioTracks()[0].onended = fail
      context.createMediaStreamSource(stream).connect(recorder)
      // The processor writes no output samples, so this connection is silent.
      recorder.connect(context.destination)
      await context.resume()
      ipcRenderer.send('speech:listening')
    } catch {
      fail()
    }
  },
  { once: true },
)
