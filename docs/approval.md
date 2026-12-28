# Second-person review in hosted teams

When a hosted department requires review, a saved reply waits for another authorized person. The reviewer opens the ticket, reads the conversation and the proposed reply, then chooses **Approve this version**. Approval alone never contacts the customer. Sending and closing without reply remain separate actions under the account’s live write settings. A selection containing a pending draft cannot be sent or closed.

Saving an edit or asking the agent to revise a reply starts a new review. Discard unsaved changes to see the last shared version. If permissions or the draft changed, refresh and check the new version before continuing.

The desktop reads the hosted draft again before approval and compares the decrypted text, author, version, state and review permissions with the displayed copy. It sends only the opaque ticket and revision handles, account scope and expected version to the hosted approval operation. The server must atomically check the version, enforce distinct identities and reviewer permissions, and reject claims without a required approval. Approval preserves the draft author and encrypted body, records the reviewer and increments the version. The desktop checks the result and rechecks the hosted record before claiming any action.

This feature requires a hosted department with review enabled. Other storage modes retain their existing behavior. To require the coordinator for managed desktop sends, configure the signed device policy to require team access and restrict its coordinator to the hosted endpoint. This does not control actions taken directly in the helpdesk.
