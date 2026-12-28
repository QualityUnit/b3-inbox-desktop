# Importing historical conversations

Open **Knowledge → Import conversations** in an encrypted account. Choose the optional inclusive creation dates in UTC and select a local JSON or JSONL file. The panel shows counts for processed, imported and skipped tickets. Importing uses no AI tokens and creates no live tickets, replies or drafts.

## File format

The importer accepts a normalized export, independent of the original helpdesk. Use UTF-8. A JSON file contains an array of tickets, up to 16 MB. For larger sets, use JSONL or NDJSON with one complete ticket object per line. The panel includes a sample with your account’s exact source and host.

```json
[
  {
    "source": "liveagent",
    "host": "https://desk.example.com",
    "id": "T-501",
    "created": "2026-03-19T13:40:00Z",
    "department": "support",
    "channel": "email",
    "subject": "Finding past invoices",
    "messages": [
      { "role": "customer", "text": "Where can I download an invoice?" },
      { "role": "note", "text": "Internal context only." },
      { "role": "agent", "text": "Open Billing and choose Invoices." }
    ]
  }
]
```

- Supply the exact account `source` and `host`, a stable ticket `id` as a string, a creation date or timestamp with timezone, and the complete ordered `messages` array. Use the original helpdesk ID for matching historical LiveAgent records.
- `subject`, `channel` and `department` are optional for unrestricted accounts. A department-filtered account requires the matching department ID on every ticket.
- Each message needs `text` and `role`. Use `customer` for customer messages, `agent` for human replies, `assistant` for bots and `note` for internal notes. You can include a message date or timestamp in `at`. The app honors file order. Do not mark automated replies as human answers.
- Maxima per ticket are 1.9 MB of serialized JSON, 5,000 messages and 250,000 characters per message. Convert HTML to plain text first. Attachments and other fields are ignored. A preview-only CSV or a scan database containing metadata cannot restore lost message bodies.

The importer commits up to 64 tickets at a time. If you stop or encounter invalid data, earlier completed batches remain in the database. Correct the file and reimport it. Duplicate IDs in the active scope are skipped, including newer versions of previously imported tickets. To replace a dataset, first verify you have the full original export, then clear the previous import and reload.

## Learn with human review

**Ticket map → Text clusters** groups imported subjects and customer messages using local topic rules. **Reply topics** uses the most frequent recognized tag across human and bot replies. Unrecognized entries remain available in the list. An imported ticket takes precedence over a matching legacy preview while present.

Under **Knowledge → Import conversations**, open **Guide suggestions**. The extractor looks for a customer question followed by a human response. It excludes notes and clears the pending question when a bot replies. It skips pairs too long for evaluation. Each proposal is a local excerpt with partial redaction. Read the original, generalize the advice and remove private details before confirming and saving a reviewed guide. Only saved guides enter notebook search and can become context for the selected AI provider. Dismissing a suggestion keeps the original conversation.

**Ticket trends → Backtest → Use imported conversations** loads up to 100 recent eligible question and human answer pairs in the selected department. Inspect the sample before authorizing a test. Running a backtest sends the selected original questions, human answers and matching references to your configured provider and can consume tokens. Use independent examples to evaluate coverage.

## Retention and deletion

Imports stay in the account’s encrypted SQLite database, including when separate files are selected for ordinary inbox content. The import is scoped to the account, connector, host and configured department. Changing scope hides the corresponding import. Return to that scope to manage it. Normal inbox cleanup does not expire this archive.

**Delete imported conversations** removes the current scope’s imported messages and pending suggestions after confirmation. It leaves reviewed guides, legacy previews, source files and live tickets unchanged. Remove saved guides separately in the notebook. Forget any retained backtest sample separately or quit the app. Erasing the local profile also removes imports. SQLite can reuse freed pages without immediately reducing database file size.
