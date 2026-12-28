import type { Ticket, Draft, Message, Evidence } from '../types'
const groups = [
  [
    'Guest articles',
    'Please send a short outline and tell us who would benefit from the article. Our editor will review your idea.',
    'Ask contributors for an outline and intended audience before editorial review.',
  ],
  [
    'Hiring',
    'Please check our careers page for current openings and application details.',
    'Direct applicants to current listings without promising an opening.',
  ],
  [
    'Partnerships',
    'Could you share your proposed audience, timeline and what you’d like us to contribute?',
    'Collect scope and timing before committing to a partnership.',
  ],
  [
    'Product questions',
    'You can export your conversations from Settings → Data → Export. Select your date range and choose CSV.',
    'Workspace admins can export conversations as CSV in Settings → Data → Export.',
  ],
]
const data = [
  [
    'Maya Chen',
    'Guest article on customer retention',
    'Would you consider a 1,400-word guide to improving retention? I can include examples from our customer interviews.',
  ],
  [
    'Theo Grant',
    'Writing for your blog',
    'Do you accept outside contributors? I’d like to cover onboarding.',
  ],
  ['Sara Khan', 'Open design roles', 'Are you hiring product designers this quarter?'],
  ['Nina Lopez', 'Joint webinar in April', 'Would you co-host a session for our community?'],
  [
    'Leo Park',
    'Exporting support conversations',
    'As an admin, how can I download last month’s conversations into a spreadsheet?',
  ],
  ['Ava Lewis', 'Editorial guidelines', 'Could I submit a piece on building a support team?'],
  ['Eli Brooks', 'Engineering opportunities', 'Are there any open software engineering positions?'],
  ['Ada Holt', 'Newsletter collaboration', 'Would you like to collaborate on our spring newsletter?'],
  ['Luca Rossi', 'Blog submission', 'Can I submit an article on customer success metrics?'],
  ['Ella James', 'Customer success positions', 'Are you looking for a new customer success manager?'],
  ['Noah Reed', 'Data download', 'Where can admins download the conversation CSV?'],
  ['Zoe Clark', 'Partner event', 'Interested in presenting at a virtual event?'],
  ['James Hill', 'Contributing a tutorial', 'Can I submit a tutorial to the blog?'],
  ['Owen Mills', 'Remote vacancies', 'Is your team hiring remotely?'],
  ['Bea King', 'Monthly CSV', 'I’m a workspace admin. Can I export my conversations?'],
  ['Tom Wu', 'Co-marketing opportunity', 'Can we discuss a joint workshop?'],
]
const group = (ticket: Ticket) =>
  groups[[0, 0, 1, 2, 3, 0, 1, 2, 0, 1, 3, 2, 0, 1, 3, 2][Number(ticket.id.slice(5))]]
export function demoTickets(): Ticket[] {
  return data.map(([customer, subject, text], i) => ({
    id: 'demo-' + i,
    customer,
    subject,
    department: [4, 10, 14].includes(i) ? 'Support' : 'Marketing',
    source: 'demo',
    messages:
      i === 4
        ? [
            {
              role: 'customer',
              text: 'We are preparing our monthly support report. Is there a way to export our conversations?',
            },
            { role: 'agent', text: 'Yes. Could you tell me what format your reporting team uses?' },
            {
              role: 'customer',
              text: 'They work in spreadsheets. I cannot find an export button in the inbox.',
            },
            { role: 'note', text: 'Check access level before recommending the admin export.' },
            {
              role: 'agent',
              text: 'Export settings are available to workspace admins. Do you have that role?',
            },
            { role: 'customer', text },
          ]
        : [{ role: 'customer', text }],
    revision: '1',
    updatedAt: new Date(Date.now() - (i + 1) * 180000).toISOString(),
  }))
}
export function demoEvidence(t: Ticket): Evidence[] {
  const [title, , text] = group(t)
  return [{ title, text, path: 'Sample handbook / ' + title }]
}
export function demoDraft(t: Ticket, chat: Message[], previous?: Draft): Draft {
  const [groupName, answer, reason] = group(t)
  const name = t.customer.split(' ')[0]
  const request = chat.at(-1)?.text || ''
  let body = previous?.body || `Hi ${name},\n\nThanks for reaching out. ${answer}\n\nBest,\nThe team`
  if (/short/i.test(request)) body = 'Hi ' + name + ',\n\n' + answer
  else if (/warm|friend/i.test(request))
    body = body.replace(
      /^Hi [^,]*,\s*(Thanks for reaching out. )?/,
      `Hi ${name},\n\nIt’s lovely to hear from you! Thanks for taking the time to write to us. `,
    )
  else if (/^add:/i.test(request))
    body = body.replace(/(\n\nBest,\nThe team)?$/, (m) => '\n\n' + request.slice(4).trim() + m)
  else if (request) throw Error('Demo supports “shorter”, “warmer” or “add: your text”.')
  return { group: groupName, body, reason, needsInput: false }
}

// The offline demo only simulates the edits supported by demoDraft.
export function demoDiscussion(ticket: Ticket & { draft?: Draft }, text: string) {
  const instruction = text.replace(
    /^(?:(?:can|could) you )?(?:please )?(?:make (?:it|the (?:draft|reply)) )?/i,
    '',
  )
  const edit =
    /^add:\s*\S/i.test(text) ||
    /^(?:shorter|warmer|friendlier|shorten(?: (?:it|the (?:draft|reply)))?)[.!?]*$/i.test(instruction)
  const base = demoDraft(ticket, [])
  const draft =
    ticket.draft && edit
      ? {
          ...demoDraft(ticket, [{ role: 'user', text }], ticket.draft),
          group: 'draft.revise',
          reason: 'Updated the suggested reply for review.',
        }
      : { ...base, group: 'Discussion', body: 'Demo · ' + base.reason }
  return { draft, evidence: demoEvidence(ticket), searches: undefined }
}
