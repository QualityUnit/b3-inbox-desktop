import { readFileSync, writeFileSync } from 'node:fs'
import { NtExecutable, NtExecutableResource, Data, Resource } from 'resedit'
const target = process.argv[2]
const exe = NtExecutable.from(readFileSync(target), { ignoreCert: true })
const resources = NtExecutableResource.from(exe)
const groups = Resource.IconGroupEntry.fromEntries(resources.entries)
if (!groups.length) throw Error('Missing Windows icon group')
const icons = Data.IconFile.from(readFileSync('branding/b3-inbox.ico')).icons.map((x) => x.data)
for (const group of groups.filter((g) => g.id === groups[0].id))
  Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, icons)
resources.outputResource(exe)
writeFileSync(target, new Uint8Array(exe.generate()))
