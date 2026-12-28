import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createBoardServer } from './server'
process.umask(0o077)
const file = process.env.INBOX_TEAM_CONFIG
if (!file) throw Error('Set INBOX_TEAM_CONFIG to a private JSON permissions file.')
const db = new DatabaseSync(process.env.INBOX_TEAM_DB || 'team.sqlite')
const port = Number(process.env.PORT || 7359)
createBoardServer(db, JSON.parse(readFileSync(file, 'utf8'))).listen(port, '127.0.0.1', () =>
  console.log('Draft service listening on loopback port ' + port),
)
