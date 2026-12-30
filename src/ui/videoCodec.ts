// Treat power-efficiency reports as hints only. Keep the complete browser codec
// list (including repair codecs) for peers that don't support the first choice.
export async function preferEfficientVideo(pc: RTCPeerConnection) {
  try {
    const video = pc.getTransceivers().find((t) => t.receiver.track.kind === 'video')
    if (!video?.setCodecPreferences || !navigator.mediaCapabilities?.encodingInfo) return
    const codecs = RTCRtpReceiver.getCapabilities('video')?.codecs
    if (!codecs?.length) return
    const efficient = await Promise.race([
      Promise.all(
        codecs.map(async (codec) => {
          if (!/^video\/(VP8|VP9|H264|AV1)$/i.test(codec.mimeType)) return false
          try {
            const info = await navigator.mediaCapabilities.encodingInfo({
              type: 'webrtc',
              video: {
                contentType: codec.mimeType + (codec.sdpFmtpLine ? ';' + codec.sdpFmtpLine : ''),
                width: 1920,
                height: 1080,
                bitrate: 2400000,
                framerate: 18,
              },
            })
            return info.supported && info.smooth && info.powerEfficient
          } catch {
            return false
          }
        }),
      ),
      new Promise<undefined>((done) => setTimeout(done, 100)),
    ])
    if (!efficient?.some(Boolean) || pc.signalingState === 'closed') return
    const order = [...codecs.filter((_, i) => efficient[i]), ...codecs.filter((_, i) => !efficient[i])]
    if (order.some((c, i) => c !== codecs[i])) video.setCodecPreferences(order)
  } catch {
    // Older runtimes and unsupported combinations keep browser negotiation.
  }
}
