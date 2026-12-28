export type DepartmentNames = Record<string, string>
export function departmentName(names: DepartmentNames | undefined, id: string) {
  return names && Object.hasOwn(names, id) ? names[id] : id
}
export function departmentLabels(rows: { id: string; name: string }[]): DepartmentNames {
  const entries = new Map(rows.map(({ id, name }) => [id, name.trim()]))
  const counts = new Map<string, number>()
  for (const name of entries.values())
    counts.set(name.toLowerCase(), (counts.get(name.toLowerCase()) ?? 0) + 1)
  return Object.fromEntries(
    [...entries].map(([id, name]) => [
      id,
      counts.get(name.toLowerCase())! > 1 ? name + ' (' + id + ')' : name || id,
    ]),
  )
}
export function findDepartment(ids: string[], names: DepartmentNames | undefined, input: string) {
  const key = input.trim().toLowerCase()
  const hits = ids.filter(
    (id) => id && (id.toLowerCase() === key || departmentName(names, id).toLowerCase() === key),
  )
  return hits.length === 1 ? hits[0] : undefined
}
