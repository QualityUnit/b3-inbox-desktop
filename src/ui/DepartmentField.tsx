import { departmentName, type DepartmentNames } from '../core/departments'

export function DepartmentField({
  names,
  value,
  change,
  empty,
  disabled,
}: {
  names: DepartmentNames
  value: string
  change: (value: string) => void
  empty: string
  disabled?: boolean
}) {
  const choices = Object.keys(names)
  if (value && !Object.hasOwn(names, value)) choices.push(value)
  choices.sort((a, b) => departmentName(names, a).localeCompare(departmentName(names, b)))
  return (
    <select value={value} required={!empty} disabled={disabled} onChange={(e) => change(e.target.value)}>
      <option value="">{empty || 'Choose a department'}</option>
      {choices.map((id) => (
        <option key={id} value={id}>
          {departmentName(names, id)}
        </option>
      ))}
    </select>
  )
}
