import React from 'react'
import { BookOpen, LockKeyhole } from 'lucide-react'
export function KnowledgeMenu({
  personal = false,
  switchView,
}: {
  personal?: boolean
  switchView: () => void
}) {
  return (
    <nav className="knowledgeMenu" aria-label="Knowledge libraries">
      <button
        aria-label="Company knowledge"
        aria-pressed={!personal}
        onClick={personal ? switchView : undefined}
      >
        <BookOpen size={14} />
        Company
      </button>
      <button
        aria-label="Private knowledge"
        aria-pressed={personal}
        onClick={personal ? undefined : switchView}
      >
        <LockKeyhole size={14} />
        Private
      </button>
    </nav>
  )
}
