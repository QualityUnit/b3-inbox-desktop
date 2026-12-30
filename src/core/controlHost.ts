export function waylandHost(platform: NodeJS.Platform = process.platform, env = process.env) {
  return (
    platform === 'linux' &&
    env.XDG_SESSION_TYPE === 'wayland' &&
    !!env.WAYLAND_DISPLAY &&
    !env.SSH_CONNECTION
  )
}
export function controlHost(platform: NodeJS.Platform = process.platform, env = process.env) {
  if (waylandHost(platform, env) || platform === 'darwin' || platform === 'win32') return true
  return (
    platform === 'linux' &&
    env.XDG_SESSION_TYPE === 'x11' &&
    /^:[0-9]+(?:\.0)?$/.test(env.DISPLAY ?? '') &&
    !env.WAYLAND_DISPLAY &&
    !env.SSH_CONNECTION
  )
}
