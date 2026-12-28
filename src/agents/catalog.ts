export const binaries = {
  codex: 'codex',
  claude: 'claude',
  kiro: 'kiro-cli',
  gemini: 'gemini',
  opencode: 'opencode',
} as const
export const extraAgents = ['kiro', 'gemini', 'opencode'] as const
export type ExtraAgent = (typeof extraAgents)[number]
export const agents = ['codex', 'claude', ...extraAgents] as const
export type Agent = (typeof agents)[number]
export const agentName = {
  demo: 'Demo assistant',
  codex: 'Codex',
  claude: 'Claude Code',
  kiro: 'Kiro CLI',
  gemini: 'Gemini CLI',
  opencode: 'OpenCode',
}
