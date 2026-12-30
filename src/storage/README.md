# Desktop storage

Every desktop account uses encrypted SQLite by default, including free and offline accounts. Local storage settings also let you move tickets, drafts and guides into individual encrypted files in the account’s `.sqlite.payloads` directory. SQLite retains metadata, search indexes, history statistics and audit records. Migration may require space for both copies.

## Personal and organization workspaces

The sidebar picker shows the active workspace, project and helpdesk account. When you use Personal while signed in, the separate “Signed in” line identifies your organization. Signing in alone leaves personal projects in Personal.

To move a project, sign in with desktop access, select the destination organization and choose **Move personal projects…** in the picker. Select one or more projects and confirm the destination. Each project moves with all its accounts. Disconnect existing team sharing first. A project cannot use a knowledge folder that overlaps another workspace’s folder.

The move updates the encrypted profile catalog on this computer. Account databases stay in place. External Markdown files keep their existing paths and filesystem permissions. The move itself uploads no tickets, guides or credentials and grants no other member access. To collaborate, configure helpdesk and department access, approve the device and choose whether to share drafts or knowledge. Private guides stay local.

Use a workspace-aware version of the desktop app for this profile. Earlier versions cannot enforce the workspace boundaries.

## Automatic cleanup

In Settings → Local storage choose how many inactive calendar months to keep completed tickets. The default is **Never**. After saving, at startup and once a day while the account is active, b3.inbox checks the current account and department when idle. Only sent or resolved tickets qualify. The most recent helpdesk update, local change or audit event determines age. Tickets without a usable helpdesk timestamp remain available.

Cleanup removes local inbox rows and their managed ticket files, then compacts SQLite when free pages are available. Large compactions need temporary disk space. A revision fingerprint prevents the same unchanged ticket from being imported again. A new revision or update time allows it back. Turning cleanup off stops future removal and does not restore deleted copies.

Helpdesk originals, other desktops, cloud records, source archives, audit history, learned guides and historical topic statistics have their own lifecycles.

## Search and migration

Use `search refund` for local ticket messages and drafts, or `knowledge refund policy` for hybrid guide search. These commands work offline with either storage format. The app searches account data locally. Connected AI providers receive selected context during drafting, and natural language commands may go to the provider. The built-in assistant cannot change disk protection.

On startup, prior plaintext account databases and their managed files migrate to encrypted storage automatically. Keep a complete backup before upgrading. External plaintext exports, backups, deleted files and source folders are outside this migration.

Close b3.inbox and back up the complete profile, including the registry, account databases, vaults, and matching payload folders. A database-only snapshot cannot recover file-backed content. Do not mix versions. Keep OS credential-store access.

## Protected databases

The desktop uses SQLite3 Multiple Ciphers with its SQLCipher 4 compatible format. Each profile gets a random 256-bit secret. Electron safeStorage wraps it using the current OS account's credential store. The app requires working credential storage and refuses to open a vault when the key is missing or incorrect. No recovery key is uploaded.

This protects the registry and encrypted account databases and their SQLite WALs at rest. Protected account files use AES-256-GCM with the account file key held in encrypted SQLite. The running application can read the data. Source knowledge folders, external ticket archives, synchronised data, AI provider files, old backups, and exports have their own storage policies. Use full-disk encryption to protect temporary files and older disk snapshots.

## Before the first encrypted launch

1. Close all copies of the desktop app. Older versions cannot open the migrated file. Leave at least twice the current database size free for the migration and rollback copies.
2. Keep a protected backup of the entire profile and OS credential store. Existing installations keep their original Electron data directory and credential identity. Do not rename or move the profile. Any original database backup may contain plaintext. Apply your retention policy after verifying the upgrade.
3. Start the new version under the same OS identity. Confirm that workspaces, historical knowledge, and pending drafts appear.

During migration, the app verifies the original SQLite file and folds committed WAL records into it. It makes a temporary copy under `inbox.sqlite.vault.staging/` with restricted permissions. The copy may contain plaintext until rekeying finishes. The app verifies the encrypted file by reopening it and running a SQLite integrity check, saves an encrypted migration snapshot, then publishes the vault and atomically replaces the main database. Existing encrypted profiles skip this process. A check at startup verifies the key and database header before use.

## Backup and recovery

Always stop the app before copying files. Preserve `inbox.sqlite`, any matching `-wal`, `-shm` or `-journal` files, and the entire `inbox.sqlite.vault/` directory together. The wrapped key in `key` also needs access to its original OS credential store. Losing either can make the database unrecoverable.

- If credential storage is locked, unlock it under the original user and restart. Never create a replacement key for an existing profile.
- If the process stopped after publishing the vault but before swapping the database, startup verifies the original against the saved fingerprint and tries to complete the swap. If the original changed, preserve both copies for manual review.
- If only a `.vault.staging` directory remains, preserve the original database and all sidecars first. After confirming the original is intact, move the staging directory to private, encrypted storage outside the profile and retry. Treat its contents as sensitive.
- To restore from an ordinary backup, move the entire current profile to a separate protected location and restore all matching files from a single snapshot. Never mix WAL files from two snapshots.
- The one-time migration snapshot `inbox.sqlite.vault/before.sqlite` contains data through the migration. New installations do not have this file. For emergency rollback, preserve the entire current profile first, move the current database and all its SQLite sidecars out of the profile, then copy `before.sqlite` to `inbox.sqlite` alongside its original complete vault. Do this only after any interrupted migration is resolved. Start the encrypted version. Reconcile all pending actions in the helpdesk before approving replies, since later activity is absent from the snapshot.

The migration snapshot remains until explicitly removed. Remove it according to company retention policy after validating the upgraded profile and a newer protected backup. Do not remove the vault or its key.

## Delete a desktop profile

Open Settings → Local storage → Delete local data. Confirm in the native desktop dialog. Cancel is selected by default. Wait for active sync, sending and history jobs to finish first.

The app clears session storage and cache, closes the databases, removes the profile registry, account databases, vaults, migration copies and managed payloads, then quits. Local edits and device keys can be lost permanently. The next normal launch starts setup. A launcher configured to import an archive can populate it again.

This is file deletion, not a physical disk overwrite. Other profiles, external source files, OS backups, exports, standalone server files and other devices are separate. Revoke external grants with the corresponding service. To delete a hosted workspace, its owner must also use the cloud dashboard.

## Local edit history

Notebook → History shows the last ten superseded local edits per guide. Restore as draft loads an earlier version into the editor. Save & index commits it as a new local edit. Deleting the local guide or restoring the source also clears its edit history. Versions stay in the account database, including in file mode. Shared versions have their own publication and approval process.

After a group revision, Undo last revision restores the last local draft versions in this session. A new edit, a change to the ticket, an account reload or team sharing can invalidate undo. Sending and resolving tickets, publishing knowledge and deleting data cannot be undone this way.
