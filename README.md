# b3.inbox

A local-first desktop preview for preparing and reviewing customer replies across accounts. Start with **Try demo inbox** for 16 synthetic conversations and ten prepared drafts. No login or model usage is needed in the demo. Try “shorter”, “warmer” or “add: Please send the URL.” in the draft chat. Sync restores completed samples.

## Development

See [desktop preview builds](docs/builds.md) for native packaging, test artifacts and signing requirements.

Use Node.js 24 and npm. Run `npm ci`, then `npm start`. Run `npm test` for connector and queue tests. Run `npm run build && npm run smoke` to exercise the actual Electron onboarding and inbox in a temporary profile. On macOS, `npm run package:mac` builds an ad hoc signed local app in dist. This build is for local evaluation and has no distribution signature or notarization.

## Ticket assistant

Use one prompt in ticket detail. Ask “What did the customer request?” for a private answer or “Make the reply shorter” to edit the suggested reply. The selected agent interprets the latest request during the same turn. Ambiguous requests should stay in the discussion. Check the result before sending. Revised shared drafts use the existing team workflow, and local revisions can be undone while their version is current. The offline demo understands “shorter”, “warmer” and “add: your text”.

## AI commands and recurring jobs

Open **Ask AI** with Ctrl+K or ⌘K. Preview a command before applying it. Direct shortcuts work locally, including in the demo. Other requests go to the active account’s configured AI provider with the command vocabulary. Avoid including secrets. The agent can propose one supported action at a time. It cannot change credentials, storage permissions, executable paths, team policy or live-write permissions. AI can prepare and revise replies for human review. The command interface cannot approve a draft, send a reply or close a ticket.

Try `search refund`, `similar`, `revise Make this shorter`, `usage`, `schedule index 360` or `pause sync`. Open **Scheduled tasks** with the clock button. Each account stores one interval per task from 5 to 43,200 minutes. Sync defaults to five minutes. Reindexing and filling the draft queue start paused. Jobs run for the active non-demo account while the desktop is running. Missed intervals run once when available. Pausing an interval leaves startup and manual sync intact. Sync can automatically prepare drafts and share them under existing settings. No scheduled action can send or resolve a ticket.

## Reviewing drafts away from your desk

[Phone review](docs/mobile.md) is off by default. Choose a private HTTPS connection or an encrypted relay, then open **Security & sync → Phone review**. Select up to ten drafts, scan the one-time QR code and verify the number on your computer. The browser is read-only. The [iOS and Android companion](mobile/README.md) can also request AI revisions, edit, approve and send when explicitly permitted. Access lasts up to 15 minutes while your computer stays awake. Use demo mode to test before enabling live writes.

[Hosted second-person approval](docs/approval.md) is a separate desktop workflow. The reviewer must use their own authorized agent account.

## Connecting an account

1. Create a project and choose a trusted folder of Markdown or plain text guides. This folder is a suggestion. Give each account explicit access to the project folder or select its own folder.
2. Choose an installed agent and confirm its executable. See the sign-in requirements below. Continue checks the selected CLI without sending a ticket. Settings → Agent overrides the project choice for one inbox. Changing provider resets pending local drafts. Failures never switch to another provider automatically.
3. Add one or more accounts. Choose the draft queue size for each account before saving. **Ticket text, including internal notes, chat, the prior draft and excerpts the agent requests, is sent to the selected provider for model processing.** Only connect accounts and documents you are authorized to process this way. Closing the window on macOS leaves the app running. Quit to stop background work.
4. Review the conversation, suggested answer and evidence. Edit directly or request a revision. Select similar tickets to compare individual replies before approval. Live actions are off on startup and after switching accounts. Enable them per account in Settings only after testing on a sandbox. Review the selected drafts and choose Send. For a single live ticket, clicking Send immediately sends the displayed reply including edits. Selected batches require confirmation. A teammate’s approval alone never sends a reply.

### Team communication

Open [Team chat](docs/team-chat.md) for encrypted department channels, private groups, direct messages, ticket discussions and calls. Messaging and calls are optional. Both start disabled.

### Ticket actions

Open **Actions** next to a ticket ID. You can act on a loaded ticket without preparing a draft. Live changes require an enabled account and manual confirmation. Postponement uses your computer’s time zone. Marking a ticket answered changes its status without sending the draft. Provider workflows can still trigger notifications.

LiveAgent discovers tools through MCP. Available options include postponement, silent resolution, answered status, spam, internal notes, assignment, transfer, tags, summary, field values and deletion. Eligible completed tickets can be reopened, unmarked as spam or restored as permanently closed. Use the ticket ID to open provider-specific workflows in the help desk. Coordinated team tickets retain the existing claim and approval workflow for resolution. Other management actions on those tickets need the original help desk.

Other connectors expose selected operations such as pending and internal notes in Zendesk, pending and closed in Freshdesk and Freshservice, notes in Jira, postponement in Intercom, pending in Help Scout, Gmail labels and Outlook Junk. Permissions and custom workflows may limit these actions.

### Controlling automatic drafts

**Replies to prepare ahead** is available during account setup and in Settings. Choose 0 for **On demand**, or set a target from 1 to 100. New accounts default to 10. Type `target 3` in Ask AI to preview a change. Save the setting to apply it.

- The active account fills its queue after a successful sync. Prepared replies, drafts needing review, in-progress work and failed attempts occupy slots. A shared draft counts once. Lowering the limit keeps existing drafts and allows outstanding requests to finish.
- **Daily limit for automatic AI requests** is optional. Leave it empty for unlimited refills, or set a per-account limit from 1 to 10,000 attempts. A queue of 5 with a daily limit of 15 keeps up to five drafts ready and starts at most 15 automatic requests per UTC day on this installation. The counter survives restarts and provider changes. Failed attempts count because a provider may have processed the request.
- **Prepare reply**, explicit retries, revisions, other AI commands and backtests can consume tokens independently. Neither limit is a hard token or billing cap. **Usage** shows the current queue, daily attempts and an estimate based on measured requests.

### How agents search your knowledge

Drafts, revisions and backtests start with the question or conversation and search instructions. The agent can request hybrid, exact syntax or vector searches of the active account’s indexed guides and subscribed skills. Each request returns up to three new passages. The agent can refine once. Raw archive conversations, file paths and credentials are excluded from the search interface. Historical article citations can improve ranking when enabled. Reviewed guides saved from imports are searchable.

Open **Guidance & sources → Agent searches** to see queries and result counts. The same CLI may be invoked up to three times per draft. Each automatic invocation counts against the daily limit. If the limit interrupts a search, review manually or retry later. The agent cannot send or resolve tickets through search.

### AI providers

Choose the default agent in setup or change it in **Settings → Agent** for an individual inbox. Connect a trusted installation. A successful setup check does not guarantee available credits or a valid remote session. Try a synthetic ticket first.

- **Codex** uses `codex login`. **Claude Code** uses `claude auth login`.
- **Kiro CLI** uses `kiro-cli login` and requires CLI 3.x. The desktop validates a temporary [custom agent](https://kiro.dev/docs/custom-agents/configuration-reference/) with tools and MCP imports disabled. [Headless runs](https://kiro.dev/docs/cli/headless/) use the existing Kiro profile. Review global hooks, account policies and session retention before use.
- **Gemini CLI** requires [Google sign-in](https://geminicli.com/docs/get-started/authentication/) with file-backed OAuth credentials. The desktop uses a scratch profile and a [deny-all tool policy](https://geminicli.com/docs/reference/policy-engine/). Keychain-only profiles and API keys are unsupported.
- **OpenCode** requires a default `model` in the user's `opencode.jsonc` or `opencode.json` for `openai/` or `github-copilot/` with matching OAuth sign-in. Use the agent's own configuration to choose it. The desktop isolates that provider, disables sharing and external plugins and requests [deny-all permissions](https://opencode.ai/docs/permissions/). Custom endpoints are excluded.

The Gemini and OpenCode adapters require permission to create temporary file symlinks to the CLI's existing credentials. If unavailable, setup fails. Credential refresh is controlled by each CLI. For managed installations, explicitly authorize each desired identifier in the signed provider list (`codex`, `claude`, `kiro`, `gemini`, `opencode`). Existing policies do not gain any new permissions.

Developed with Codex CLI 0.180.0 and Claude Code 2.1.358. Claude Code requires a supported first-party Claude subscription. The adapter checks sign-in before generation, uses a temporary working directory, disables built-in tools and session persistence and requests structured output. Use a trusted CLI and review enterprise-managed settings, which can still apply under safe mode. The local activity panel tracks each provider separately. Claude subscription limits are unavailable in this build.

All AI tasks use the selected local agent CLI and its signed-in account. b3.inbox does not call language model endpoints directly. The agent may send content to its provider. Only use an agent authorized to process your data.

### LiveAgent

Enter the HTTPS helpdesk origin and select **Connect with LiveAgent**. The app discovers the same-origin MCP resource and authorization server, registers a public desktop client and opens the default browser. Consent uses a loopback callback, state and S256 PKCE. Refresh tokens rotate in OS-protected storage. OAuth authorizes MCP with the agent's permissions. Live writes still require separate local activation and review. See [LiveAgent MCP integration](https://support.liveagent.com/647358-MCP-Integration-for-agents). After a daily tool limit, OAuth polling pauses until the next UTC day. Unchanged ticket metadata can reuse a cached conversation. Actions always reload the remote ticket.

For REST, supply the HTTPS origin, REST v3 API key and optional department ID. Test checks read access. For live actions set the same-origin Streamable HTTP MCP endpoint and bearer token in account settings. The server must implement the ticket tools in [the adapter](src/connectors/mcp.ts), including explicit silent resolution. For development, LIVEAGENT_MCP_URL and LIVEAGENT_MCP_TOKEN are fallback environment variables. LIVEAGENT_MCP_READ=1 switches reads to MCP globally. Leave it unset for normal multi-account REST reads.

### Zendesk

Use the tenant origin such as `https://example.zendesk.com` and an optional numeric group ID. The connector checks new and open tickets and imports conversations awaiting an agent reply. Send posts a public comment. Resolve marks the ticket solved without a comment. Zendesk automations can still notify customers.

For an internal pilot, use the agent email and API token. For distribution to multiple customers, [request a global OAuth client from Zendesk](https://developer.zendesk.com/documentation/marketplace/building-a-marketplace-app/set-up-a-global-oauth-client/) before rollout. Configure a public PKCE client with callback `http://127.0.0.1:47386/zendesk` and scopes `read tickets:write`. Launch with `ZENDESK_CLIENT_ID` set to the client identifier. Connect with Zendesk opens your browser and uses the [authorization code and refresh token flow](https://developer.zendesk.com/api-reference/ticketing/oauth/grant_type_tokens/). Reconnect existing pilot accounts when switching to OAuth. Check the client, callback and scope approvals against a sandbox before use.

### Freshdesk

Enter the tenant origin such as `https://example.freshdesk.com`, the agent's API key and an optional numeric group ID. The [Freshdesk API](https://developers.freshdesk.com/api/) connector checks open email and portal tickets awaiting customer support. Send posts a reply. Resolve sets status to Resolved without posting a reply. Tenant notification rules can still send email. The connector checks the latest conversation before writing. Simultaneous changes in another tool remain possible.

Both connectors keep credentials in OS-protected storage and use the same local approval controls as LiveAgent. The inbox shows a bounded set of recent tickets. These connectors do not import historical archives or attachments.

### Gmail

Google requires a client secret for the b3.inbox Desktop registration. The hosted Gmail integration exchanges the PKCE authorization code and refreshes access at `https://auth.b3inbox.com/v1/google/token`. The service processes credentials transiently. It has no mailbox routes or user token store. The desktop stores the refresh grant encrypted using OS-protected storage and calls Gmail directly. The service operator could technically access tokens during processing. Use a separate registration for Drive.

Choose **Gmail → Sign in with Google**, select the approved mailbox and authorize it. Save the account in the wizard. Release maintainers supply only the public ID in `B3_GOOGLE_PUBLIC_ID` after verifying DNS, TLS and both exchanges. Other client IDs use direct Google requests. Existing direct grants require reconnection to use the hosted client. Google sign-in uses the system browser and PKCE. The gmail.modify scope permits reading, replying and archiving. The local approval switch controls app actions, not the scope of Google's grant. Revoke OAuth grants through your Google account. Archive removes the Inbox label. Replies target one sender. Attachments are not analyzed.

## Data boundaries and limitations

- Each account has a separate local SQLite file in Electron user data. API keys, OAuth client credentials, refresh tokens and saved MCP tokens use Electron safeStorage. Every plan uses encrypted SQLite by default. Settings → Local storage also offers encrypted files and an optional inactivity limit for local copies of sent and resolved tickets. Read the [migration and recovery guide](src/storage/README.md) before upgrading. External files and existing backups retain their own protections. Use a protected OS account and disk encryption. Projects separate data for one operator. They do not enforce permissions between people sharing that OS account.
- In account settings grant access to one additional shared guide folder. Review the folder contents first. A folder grant includes eligible subdirectories. Keep private files outside shared trees. Saving settings rebuilds the local index. Disconnecting a folder or changing access resets open drafts and removes previous evidence from the active data. It cannot retract earlier model requests or erase backups. Other accounts maintain independent snapshots.
- Local full-text search skips symlinks, hidden entries and common build or state directories, limits files to 1 MB and text to 50 MB. For curated workspaces containing a knowledge directory alongside scripts or an archive, it selects the knowledge tree, AGENTS.md and department guidance files such as billing-guidance.md. No ticket archive or customer data is bundled.
- The active account polls every five minutes by default. LiveAgent pages through new and open tickets independently of the AI queue, up to 10,000 per sync. At that limit the app displays a notice. Each MCP search page contains up to 50 tickets. Browsing and preparing replies fetch conversation histories on demand. Search includes subjects and contact information immediately and message text after loading. Other connectors request 25 candidates, expanding up to 100 when the queue target is higher. The source may return fewer eligible tickets or enforce pagination and quotas. Two workers prepare drafts to the selected target. Previously started jobs can finish after switching. This preview does not continuously sync every inactive account. Review and verify results. Model suggestions are fallible.
- The app rechecks revisions before sending. A failed batch stops at the first uncertain action. Check the original inbox before taking further action. A remote check and write are separate requests, so concurrent changes remain possible.
- Connector tests use synthetic fixtures. Validate real schemas, sender configuration and responses in a sandbox before using production. A detected HTTP 401 or 403 during inbox sync disables live writes and hides cached tickets until the source lists them again. The app does not mirror administrator roles or automatically revoke previously imported offline documents.


## Adding reviewed knowledge

[Import historical conversations](docs/conversations.md) from a local JSON or JSONL export. The archive is separate from the live inbox. Inspect locally extracted suggestions, remove private details and confirm before saving a guide. Use imported question and answer pairs in Backtest only after checking the sample.

[Import selected Google Drive, Google Docs and SharePoint documents](docs/documents.md) with read-only OAuth. Review each copy before indexing it. Repeat the import to refresh it.

## Learning from a local LiveAgent archive

In Settings, choose a primary knowledge folder with a compatible read-only archive at `state/scan.sqlite`. Confirm that it belongs to this LiveAgent account and enable **Historical learning**. Department-filtered accounts cannot use account-wide archives. Changing the primary folder or department clears this selection. Keep the archive separate from shared folders. The app does not collect or modify the source archive.

For new exports, put `{"host":"https://desk.example.com"}` in `state/archive.json` using the account’s exact HTTPS origin. A mismatched or invalid file disables learning. Legacy archives without that file remain supported and rely on the operator to check ownership. The [archive fixture](tests/history.test.ts) documents the required SQLite schema and timestamps.

To prepare an archive-only profile, launch the desktop executable with `--import-archive https://desk.example.com /absolute/path/to/knowledge-workspace`. This does not read credentials from standard input. It starts with automatic drafting and writes disabled. Connect through Settings when ready. The `--connect-liveagent` launch option opens OAuth for the active LiveAgent account.

The active account refreshes the report hourly on sync, even during an MCP quota pause. In **Knowledge → Manage sources**, select account guides, Markdown and plain text, an optional shared guide folder and historical learning. Select inclusive UTC ticket creation dates or leave both blank for a rolling 24 months. An end date alone starts at the earliest available ticket. Later eligible replies still count. **Reindex now** rebuilds the saved local sources without fetching open tickets. The progress bar shows tickets found, processed, skipped and eligible, plus the number of human replies. Changing sources or dates resets open drafts as indicated in Settings. A worker filters human-agent replies by the selected dates, verified outgoing metadata or chat eligibility, excluded tickets and message dates. It learns topic-to-article associations across distinct tickets. Repeated citations can promote only a text-matched excerpt from an existing primary guide. A citation is evidence of prior use, not proof of correctness. A new recommendation never becomes approved policy automatically. The history report stores aggregate counts, topic labels and public article numbers. It excludes historical bodies, individual identities and ticket IDs. See **Knowledge** for the most frequent matches. Disabling learning clears the report and resets open drafts.

## Sharing skills

Open **Knowledge → Shared skills**. Use separate company and restricted department folders with appropriate drive permissions. The desktop preview subscribes to one skills root per account. Pick a trusted synced folder accessible to the intended readers. Enable company skills and/or enter the exact department ID returned on tickets. Only publish reviewed instructions that are safe for the entire selected audience. Verify the preview before publishing. The app writes a new slug directory with a portable SKILL.md and refuses to replace an existing one.

Subscribers reuse the curated text directly without importing the publisher's ticket history. Generic guide indexing excludes SKILL.md. The skills reader accepts the app's manually curated version 1 format, ignores symlinks, and selects department guidance only for matching ticket department IDs. The matching text can be sent to the selected provider with a draft request. No scripts or external agent configuration are installed. Other compatible tools may import the Markdown file separately.

Audience metadata is a discovery filter. It cannot grant access, verify authorship or restrict someone who can already read the folder. Use storage ACLs, trusted publishers and synced folders that grant each subscriber access. Local filesystem files are created for the current OS user only. Sensitive content detection is heuristic. Disconnecting a subscription does not recall published copies.

## Company-owned sync

Start in personal mode or select **Set up encrypted sharing after saving** in the project wizard. Open **Security & sync** for each account. Enroll the device with a [signed company policy](src/security/README.md), choose an approved destination and enter the exact department ID. Only click **Start sharing** once you have reviewed the local scope. Use synthetic tickets and dedicated test storage first.

| Connection | Knowledge | Shared drafts | Shared send and resolve |
| --- | --- | --- | --- |
| [Direct peers](docs/mesh.md) | Within one configured group | Offline edits with conflict review | Disabled |
| [Private GitHub](docs/github.md) | Encrypted versioned guidance | Local only | No shared claims |
| [Company bucket](docs/s3.md) | Company and department guidance | S3, R2 or compatible HTTPS | Conditional object updates required |
| [Designated peer or node](docs/peer-node.md) or hosted cloud | Company and department guidance | Coordinated | Requires reachable service |

For a setup without an always-on computer, use the bucket for draft coordination. Select **Store knowledge separately in private GitHub** to keep guidance there. The app uses your provider credentials directly. Providers see metadata as described in each guide. GitHub-only mode leaves individual helpdesk actions local unless managed policy requires a coordinator. Use the same draft store across your team. Changing stores does not migrate existing claims. Reconcile open sends with the helpdesk first.

To publish a guide, open **Encrypted knowledge and skills**, select an audience, enter a versioned name and review the content. Share the name with recipients. They fetch and review it before enabling it for AI. No raw ticket archive is published. Bucket polling checks active ticket revisions about once per minute while the account is open, plus explicit syncs and action checks. Budget for per-object requests.

## Team drafts

Team drafts are optional. Coordinated sending requires a common store for agents using the same account, connector type, department and ticket revision. Each desktop still needs independent helpdesk access. One team department can be selected per local account. Do not mix REST and MCP for the same team, since their revision formats differ.

Choose how the team connects in **Security & sync**. Leave sharing off to work locally. For a running desktop or company Docker node, use the [private network guide](docs/peer-node.md). For hosted sync use the AWS pilot below. For shared sends, each department needs one authoritative coordinator or conditional bucket. If it is offline, shared approvals stop. There is no public relay or automatic failover.

Follow the [device enrollment and recovery guide](src/security/README.md) before connecting. Administrators verify each public device ID and issue a signed policy. Use the exact scope shown in the desktop. Distribute policy updates and revoke transport tokens separately. After rotation, publish guidance again. Previously downloaded copies cannot be recalled.

### Optional reverse-proxy coordinator

On a trusted host with Node 24, install the project dependencies including tsx. Create a private JSON file outside the repository. Use a distinct random token of at least 32 characters per employee and account, for example generated with `openssl rand -hex 32`. A permissions file has this shape.

```json
[
  {
    "agent": "Example agent",
    "host": "https://desk.example.com",
    "departments": ["department-id"],
    "token": "<replace>"
  }
]
```

For Gmail use the canonical email address in host and the exact label ID in departments (normally INBOX). Limit access to employees who may read **all** drafts in the selected department. The service enforces static department grants. It does not check individual ticket ACLs with the helpdesk. A holder can read, change or claim drafts within that scope. Remove departing employees from the file and restart the service. Revoke compromised tokens immediately.

```sh
umask 077
export INBOX_TEAM_CONFIG=/private/path/team-access.json
export INBOX_TEAM_DB=/private/path/team.sqlite
npm run team
```

Run a single instance on one machine with a local SQLite database. It binds to 127.0.0.1 on port 7359 by default. Put it behind a trusted HTTPS reverse proxy on a private network. Forward POST /v1/drafts and the Authorization header. Disable request body and authorization logging. Keep tokens out of URLs and deliver them privately. Use encrypted storage and protect backups. Start with a fresh store. Earlier versions may have stored plaintext. Secure or retire old stores and backups separately. The desktop uses HTTPS.

### Desktop workflow

In **Security & sync**, enter the service origin, department ID and personal team token. Opting in shares existing and future unsent answers for that scope. A matching remote copy takes precedence. The service receives account and department, opaque ticket and revision handles, encrypted content, sizes, timestamps, status and attribution. Devices verify signatures and decrypt locally. The coordinator remains trusted for availability, ordering and exclusive claims. Named guidance is immutable per key version. Review each shared guide before enabling it as AI evidence. Company guidance is available across accounts and departments on the same coordinator and hosted workspace. Department guidance stays within its connector, account and department. Use a separate private coordinator per company. Private AI chat, ticket history, sources and internal notes stay on the desktop. Review generated text for sensitive information before enabling this feature. Saved changes and AI revisions are shared. Unsaved typing stays private. With a designated coordinator, the active desktop checks for changes about every ten seconds and only loads replies for locally visible tickets.

Every approval still requires live writes to be enabled locally. One agent can claim a given revision. Claiming removes its draft text from the active server row before the source action. Failed or interrupted actions remain blocked for manual verification. Do not retry blindly. Changes in the helpdesk are detected at the next successful source sync. Delays are possible during quota pauses. Other tools and agents who are not connected to the same coordinator do not participate in the claim. Unclaimed drafts expire after seven days without edits. The server retains status and attribution records. Local sent history, existing backups and filesystem remnants are separate from draft removal.

## Personal and hosted workspaces

Personal mode requires no b3.inbox account, activation server or subscription. Helpdesk and model requests still go to the providers you configure. A shared filesystem folder is a separate, optional way to exchange skills. Use a private folder for personal knowledge. Existing macOS installs keep their original application support directory and credential identity.

The managed b3.inbox Cloud service is developed separately. In **Security & sync**, choose encrypted cloud and enter the approved API origin, department ID and personal grant. Local encryption works offline on every plan. Self-hosting, direct peers and company storage have no dependency on the managed service. Access tokens and signed device policies are separate. Revoke both when offboarding a device.

## License

The desktop and bundled self-hosting tools are licensed under [GNU AGPL version 3 only](LICENSE). Third-party dependencies retain their own licenses. For a commercial license, contact the project maintainers. The managed cloud service is outside this repository.

## Usage

Open **Usage** in the sidebar for the selected inbox. On live Codex accounts, opening this panel or selecting Refresh asks the configured CLI for the signed-in account's subscription limits. This does not start a model turn or send ticket content. Codex may report one or several time windows. Reset times use the computer's timezone. Other tools using the same account can contribute to these percentages.

The local counters track successful draft generations and AI revisions on this computer since installation of the usage feature. They exclude demo activity, manual edits and downloads of other agents' drafts. The token total covers only generations that returned token counts. It cannot be used to calculate the remaining subscription allowance. These counters stay in the account's SQLite database.

### Microsoft Outlook

Choose **Outlook** in the project wizard. Select **Sign in with Microsoft** and choose your mailbox. Release maintainers set the public desktop application ID in the build variable `B3_OUTLOOK_PUBLIC_ID`. Administrators can supply `OUTLOOK_CLIENT_ID` at launch. Register a public desktop client in Entra with [loopback redirect](https://learn.microsoft.com/en-us/entra/identity-platform/reply-url) `http://127.0.0.1:47387/outlook`. The IP-literal HTTP redirect may need to be registered in the application manifest. Select the account types you want to support. Authorize delegated User.Read, Mail.ReadWrite and Mail.Send with offline_access. No client secret is needed. The sign-in uses the [Microsoft authorization code flow with PKCE](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow). Your organization may require administrator consent.

Each connection uses the signed-in user's primary mailbox. Shared and delegated mailboxes are outside this pilot. The inbox examines up to 25 recent messages, grouping by conversation. It skips long or mixed-sender histories. Review sends a [reply to the latest message](https://learn.microsoft.com/en-us/graph/api/message-reply?view=graph-rest-1.0) after approval. Microsoft acceptance does not confirm delivery. Archive [moves each current Inbox message](https://learn.microsoft.com/en-us/graph/api/message-move?view=graph-rest-1.0) in that conversation to Archive. If interrupted, inspect the mailbox before retrying. Other folders and attachments are not indexed. Use the lowercase mailbox address and INBOX for team access.

### Additional helpdesks

| Source | Setup | Coverage |
| --- | --- | --- |
| [Intercom](https://developers.intercom.com/docs/references/rest-api/api.intercom.io/conversations/retrieveconversation) | Workspace ID, private app token and optional team ID | Global API endpoint. Public admin reply or close. |
| [Help Scout](https://developer.helpscout.com/mailbox-api/endpoints/conversations/list-v3/) | Mailbox ID and OAuth client ID and secret for the authorized account | Active published email conversations. Reply or close. |
| [Freshservice](https://api.freshservice.com/) | Tenant origin ending in .freshservice.com, agent API key and optional group ID | Primary workspace, open email and portal tickets. Reply or resolve. |
| [Jira Service Management Cloud](https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-request/) | Tenant origin ending in .atlassian.net, agent email, API token and numeric service desk ID | Public comments. Resolution requires one unambiguous supported transition with no additional fields. Other workflows require manual handling. |

These are pilot connections for authorized accounts. Use sandbox credentials for first verification. The local approval switch starts off. Helpdesk workflows may notify customers after a status change. Concurrent actions outside b3.inbox can race a preflight check. The new connectors read recent conversations, not historical archives. In the team service, use https://WORKSPACE.intercom.com or https://MAILBOX.helpscout.com as account identifiers with the corresponding team or mailbox ID. These identifiers are local labels. Requests go to the provider API.

### Edit indexed knowledge

Open **Knowledge → Edit knowledge** or enter `editor` in **Ask AI**. Reindex once after upgrading if your previous guides are missing. Select a guide or create a note. **Save & index** updates local search for future drafts. Edits live in the account database, leave imported files unchanged and override later changes to the same source until you restore it. Disabled sources drop out of search. Standalone notes remain available. Historical ticket counts are read-only.

Switch between visual editing and Markdown. Use source mode for unsupported syntax, large files and HTML. The current AI provider can answer questions and propose complete revisions for guides up to 24,000 characters. The request sends the current guide and recent discussion to that provider. Check the proposal before applying and saving it.

Use **Share & review** to submit or publish a reviewed version. Only the approved Markdown goes into shared guidance. Local edits, agent discussion and raw tickets are excluded. [Assign knowledge roles and review changes](src/security/README.md#owner-managed-knowledge-permissions).

### Ticket map and group revisions

Open **Ticket map** for the newest 2,000 editable drafts in the active account and selected department. The map uses the subject, latest customer message and available draft category. A local worker fits up to 24 latent dimensions with ml-matrix, compares vectors to at most 32 landmarks and draws a two-dimensional approximation. No tickets leave the device for mapping. Short, multilingual or unusual questions can land in the wrong cluster. Check the selection before acting.

Click a topic, drag a rectangle, Shift-drag another region or toggle individual dots. **Work on selected drafts** filters the inbox to that set. Clear selection to return. For up to 100 drafts, **Revise with AI** applies one instruction separately to each conversation using the configured provider and existing team sharing rules. Each draft can consume provider quota. Stop after the current draft or review individual answers before using **Review & send**. Stopping does not undo finished revisions.

### Topic trends and knowledge backtests

**Ticket trends** analyzes the active account and selected department when opened. The inbox chart compares the latest 7, 30 or 90 UTC days including today with the preceding interval using the latest update per cached ticket. It uses up to 2,000 recent tickets. A local worker combines existing AI categories, common support concepts and latent semantic analysis of recurring terms from subjects and initial customer messages. Topic labels are estimates. Check representative conversations before turning a pattern into guidance. **Document solution** starts an unsaved guide with a suggested interview prompt for the owner. Review it before sending it to the agent.

**History** counts unique eligible tickets by creation month over the last 12 months of the indexed range, using existing agent reply tags. Topics may overlap. The archive has no message bodies and cannot reconstruct human answers. Reindex after upgrading. Historical aggregates cover the account, so this tab is unavailable when filtering departments.

**Backtest** uses the first customer question and following agent response from cached tickets, or imports a JSON array with up to 1,000 pairs and a 5 MB limit.

```json
[{"subject":"Invoice","department":"Billing","question":"Where is my invoice?","answer":"Open Billing and choose Invoices."}]
```

Choose the sample size, optionally shuffle and confirm that the references are human replies permitted for the selected provider. Use held-out cases where possible. The desktop generates from the question and retrieved knowledge, then asks the same provider in a separate call to compare with the human reply. No ticket, team draft or guide is written. Missing evidence counts as a gap. Matches divided by scorable cases measure agreement supported by the current knowledge on this sample. Review scores manually for mistaken human answers, policy changes or potential training overlap. The result is not a company-wide accuracy guarantee. Runs are sequential with up to four agent calls per pair including scoring. Closing the tab forgets the results and stops after the current pair.

### Knowledge overlap and playback

Open **Ticket trends → KB overlap**. Bubble area shows open ticket count. The outer ring shows how many tickets had a reference matching a current guide path. Select a bubble to inspect the topic or work on current editable drafts. Switch to individual points to track a ticket. Counts show the cached inbox, not every request in a remote help desk. A missing reference can also mean drafting has not started yet.

After sync, local sends or resolutions and opening the report, changed snapshots are stored in the account database. Each contains up to 500 recent open ticket IDs, department and topic labels, hashed word and guide identifiers. Treat this metadata as sensitive. The next capture prunes entries older than 30 days and retains at most 60 snapshots per scope. The projection uses recent complete frames fitting 2,000 distinct versions and guides, with up to 500 current guide samples. It does not reconstruct past KB contents. Colors and coordinates stay consistent during a replay. Reopening the report can refit the layout.

### Optional encrypted vector reuse

In **Security & sync**, an enrolled cloud user can enable **Reuse encrypted vectors** for the connected department. This is off by default. Select that department in the sidebar. A mixed-department view stays local. The owner must permit exports. Only department knowledge publishers can upload. Readers can reuse signed results. Disconnecting resets consent.

Ticket map, KB overlap and inbox trends reuse LSA matrices only when the ordered model inputs, analysis type, model version, department and policy epoch match. Different local timelines or guide sets can cause a cache miss. The app still computes topic assignments and plot geometry locally. A miss or a lookup taking more than 900 ms falls back to local fitting. No new cloud endpoint is required.

The cache uses immutable encrypted department knowledge records. Numeric vectors can expose sensitive patterns, including those from local guides. Enable only if those representations can be shared with the department. No raw text, customer identifiers or guide paths are included in vector pages. The service sees normal routing metadata, encrypted sizes and access timing. Disabling reuse stops future transfers on this device and does not remove existing cloud records. Bump the corpus version when changing tokenization, weighting or model parameters.

## Inbox performance and review controls

- **Search** uses a local SQLite trigram index for large inboxes. Changes are indexed in batches and remain searchable during backfill. The renderer requests the current conversation by account and version. The service still holds the visible inbox in memory. See [measurements and scale limits](docs/search-benchmark.md).
- **Usage** reports account database, vault and payload file sizes. With measured requests, enter a future request count and an optional blended token price to estimate cost. Subscription prices are separate. Select one draft at a time in account settings to lower peak provider concurrency.
- **Draft review** compares claims and figures with source excerpts. Evidence overlap cannot prove accuracy. Use Remember a correction to save an operator-written rule locally. In Backtest, keep a sample for this session and review cases whose sources changed. Re-evaluation after a notebook save requires an explicit one-save opt-in.
- **Sync** retries eligible read failures once. A failed or interrupted write still requires verification. A missing unshared ticket is hidden on incomplete lists and can recover local work when its revision returns.
- **Private release** checks and opt-in signed update notifications are documented in [desktop verification](docs/desktop-verification.md).
