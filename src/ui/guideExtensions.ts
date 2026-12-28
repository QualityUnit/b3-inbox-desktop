import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import { TableKit } from '@tiptap/extension-table'
export const guideExtensions = () => [
  StarterKit.configure({ link: { openOnClick: false, autolink: false }, underline: false }),
  Markdown,
  TableKit,
]
