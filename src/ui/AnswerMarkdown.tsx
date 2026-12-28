import React from 'react'
import type { Root, Nodes, RootContent } from 'mdast'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { LibraryReply } from '../agents/library'

type Reference = LibraryReply['sources'][number]
function AnswerMarkdown({
  text,
  sources,
  open,
  docs,
}: {
  docs: { id: string; path: string }[]
  text: string
  sources: Reference[]
  open: (id: string) => void
}) {
  function resolve(value: string) {
    let path = value.split('#')[0]
    try {
      path = decodeURIComponent(path)
    } catch {
      return
    }
    path = path.replace(/^(?:knowledge|guide):\/\//i, '').replace(/^(?:\.\/|\/)+/, '')
    if (!path || /^https?:/i.test(path)) return
    const matches = sources.filter(
      (s) => s.id && (s.id === path || s.path.split(' · cited in ')[0] === path || s.title === path),
    )
    if (matches.length && matches.every((s) => s.id === matches[0].id)) return matches[0].id
    const exact = docs.filter((d) => d.path === path || d.id === path)
    if (exact.length === 1) return exact[0].id
    if (!path.includes('/') && /\.(md|txt)$/i.test(path)) {
      const filenames = docs.filter((d) => d.path.endsWith('/' + path))
      if (filenames.length === 1) return filenames[0].id
    }
  }
  // Convert plain numbered references in Markdown text, leaving code and existing links untouched.
  function citations() {
    return (tree: Root) => {
      function visit(node: Nodes) {
        if (!('children' in node) || node.type === 'link' || node.type === 'linkReference') return
        const nodes: RootContent[] = node.children
        const expanded = nodes.flatMap((child): RootContent[] => {
          if (child.type !== 'text') {
            visit(child)
            return [child]
          }
          return child.value.split(/(\[\d+\])/g).map((value: string): RootContent => {
            const n = /^\[(\d+)\]$/.exec(value)?.[1]
            const id = n && sources[Number(n) - 1]?.id
            const text = { type: 'text' as const, value }
            return id ? { type: 'link', url: 'guide://' + id, children: [text] } : text
          })
        })
        node.children = expanded
      }
      visit(tree)
    }
  }
  return (
    <div className="richMarkdown answerMarkdown">
      <Markdown
        remarkPlugins={[remarkGfm, citations]}
        skipHtml
        urlTransform={(url) =>
          /^(?:guide|knowledge|https?):/i.test(url) || !url.includes(':') ? url : ''
        }
        components={{
          a: ({ href, children }) => {
            const id = resolve(href || '')
            if (id)
              return (
                <button className="sourceJump" onClick={() => open(id)}>
                  {children}
                </button>
              )
            return (
              <span>
                {children}
                {href && /^https?:\/\//i.test(href) && String(children) !== href
                  ? ' (' + href + ')'
                  : ''}
              </span>
            )
          },
          img: ({ alt }) => <span>{alt}</span>,
          table: ({ children }) => (
            <div className="tableWrapper">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  )
}

export default React.memo(AnswerMarkdown)
