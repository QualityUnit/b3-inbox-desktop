const artwork = import.meta.glob<string>('./assets/bub/*.png', {
  eager: true,
  query: '?url',
  import: 'default',
})
export type Pose =
  | 'wave'
  | 'folder'
  | 'headset'
  | 'plug'
  | 'key'
  | 'checklist'
  | 'envelope'
  | 'yes'
  | 'puzzled'
  | 'run'
  | 'celebrate'
  | 'gear'
  | 'shield'
  | 'mic'
  | 'clock'
  | 'graph'
  | 'binoculars'
  | 'map'
  | 'search'
  | 'pencil'
  | 'wand'
  | 'books'
  | 'check'
  | 'coffee'
  | 'phone'
  | 'camera'
  | 'lock'
  | 'watch'
  | 'letters'
  | 'type'
  | 'heart'
  | 'plane'
export function Bub({ pose }: { pose: Pose }) {
  return (
    <img
      key={pose}
      src={artwork['./assets/bub/' + pose + '.png']}
      width={44}
      height={44}
      className="bub"
      draggable={false}
      alt=""
    />
  )
}
