const concepts: [RegExp, string][] = [
  [/\b(refund\w*|money back|reimburs\w*)\b/i, 'Refunds'],
  [
    /\b(forgot\w*|reset|recover\w*|lost)\b.{0,30}\bpassword\b|password.{0,20}(reset|recover)/i,
    'Password recovery',
  ],
  [/\b(sign.?in|log.?in|locked out|2fa|two.factor)\b/i, 'Account access'],
  [/\b(invoice\w*|receipts?)\b/i, 'Invoices'],
  [/\b(cancel\w*|unsubscribe|end my subscription)\b/i, 'Cancellation'],
  [
    /\b(guest (article|post)|blog (post|submission)|write for|editorial guidelines)\b/i,
    'Guest articles',
  ],
  [/\b(backlinks?|link exchange|link swap)\b/i, 'Link exchanges'],
  [/\b(hiring|vacanc\w*|jobs?|open positions?)\b/i, 'Hiring'],
  [/\b(export\w*|csv|download conversations)\b/i, 'Data exports'],
]
export function topic(x: { subject: string; text: string; group: string }) {
  const text = x.subject + ' ' + x.text
  return (
    concepts.find(([r]) => r.test(x.subject))?.[1] ||
    (/^(other|general|unknown|misc|shared •.*|product questions|question|support)$/i.test(x.group)
      ? ''
      : x.group.trim()) ||
    concepts.find(([r]) => r.test(text))?.[1] ||
    ''
  )
}

export function conceptLabels(text: string) {
  return concepts.filter(([pattern]) => pattern.test(text)).map(([, name]) => name)
}
