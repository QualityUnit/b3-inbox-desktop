const pick = (i) =>
  [
    'billing',
    'login',
    'delivery',
    'routing',
    'reporting',
    'payments',
    'connection',
    'integration',
    'renewal',
    'shipment',
    'support',
    'dashboard',
  ][i % 12]
export function make(i, short = false) {
  const topic = pick(i)
  const tag = [
    i % 4 === 0 ? 'account' : 'workspace',
    i % 50 === 0 ? 'refund policy' : 'general question',
    i % 1000 === 0 ? 'webhook timeout' : 'standard request',
    i === 928 ? 'case9281' : '',
  ].join(' ')
  if (short)
    return {
      id: String(i),
      subject: topic,
      customer: 'Fixture',
      department: 'Support',
      source: 'demo',
      status: 'queued',
      messages: [{ role: 'customer', text: tag }],
      chat: [],
      evidence: [],
      version: i,
    }
  let seed = i + 1
  const prose = () =>
    Array.from({ length: 6 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return (
        'We checked the ' +
        pick(seed) +
        ' settings for project ' +
        (seed % 8701) +
        ' and tested the ' +
        pick(seed >>> 8) +
        ' option again.'
      )
    }).join(' ')
  return {
    id: String(i),
    subject: 'Question about ' + topic + ' ' + (i % 501),
    customer: 'Customer ' + i,
    department: 'Support',
    source: 'demo',
    status: 'ready',
    messages: [
      { role: 'customer', text: prose() + ' ' + tag },
      { role: 'agent', text: prose() },
      { role: 'customer', text: prose() },
    ],
    draft: { group: topic, body: 'Here are the requested details for ' + topic + '. ' + prose() },
    chat: [],
    evidence: [],
    version: i,
  }
}
