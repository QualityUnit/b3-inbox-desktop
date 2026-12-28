# Import a company document

Choose **Knowledge → Import from Google Drive or SharePoint** while viewing a connected account. Paste one direct file link, sign in through your browser and check the extracted text. **Add to knowledge** indexes the reviewed copy in that account’s local notebook. No background job fetches files. To refresh, repeat the import for the same file and choose **Update local copy**. If someone edited your local copy, the app leaves it untouched. Preserve your edits separately before deleting that guide and importing again.

- Google Drive accepts a Google Docs editor link or a Drive file link. The app exports a Google document as plain text. Uploaded files may be UTF-8 Markdown, plain text or DOCX.
- SharePoint accepts a direct path like `https://example.sharepoint.com/sites/Support/Shared%20Documents/Policy.docx` or a path under `/teams/`. Use the file’s path from its details panel. Short sharing links, folders, personal OneDrive URLs and SharePoint pages are unsupported. The library must appear in the first page of the site's libraries.
- Extracted text including the heading is limited to 1 MB. Word files may be up to 8 MB, with up to 8 MB of main XML. The reader extracts text from the main body. Review tables, tracked changes and formatting before accepting. Images, external resources and embedded files are not imported.

## OAuth setup

For Google, enable the Drive API on a Google Desktop OAuth client. Supply only the public `DRIVE_CLIENT_ID` to the desktop process. Without dedicated Drive configuration, the app reuses the configured Google desktop client if available. Allow the desktop loopback callback `http://127.0.0.1:47388/`. Document access uses a separate [Drive read-only grant](https://developers.google.com/workspace/drive/api/guides/api-specific-auth). Gmail authorization is separate.

For Microsoft, register a public desktop client in Microsoft Entra with the loopback redirect URI `http://127.0.0.1:47389/sharepoint` and delegated [Sites.Read.All](https://learn.microsoft.com/en-us/graph/api/site-getbypath?view=graph-rest-1.0) permission. Tenant settings may require administrator consent. Enter the application ID in the import panel or set `SHAREPOINT_CLIENT_ID` in the desktop environment. When neither is supplied, the app tries the configured Outlook client ID. Use a dedicated registration when the existing client has broader permissions.

## What stays on the device

Both OAuth scopes can read more than the chosen document. Only sign in with a trusted client and an account permitted to access these documents. The app uses PKCE and a one-time browser sign-in. It requests no offline access and stores no document provider access or refresh token. The desktop resolves SharePoint site and library metadata and fetches the selected file. Signed downloads must remain on the same tenant host and receive no Graph bearer token.

Discarded or expired previews are not indexed. A preview is valid for ten minutes. The app stores the imported copy and normal local guide revision history, plus a hash of the source identity and a guide/version reference for refresh. Files in the remote provider are never modified. Revoking source access does not erase previously imported copies. Remove a copy through **Edit knowledge**. Existing drafts, shared replies or material already processed by an AI provider may still contain excerpts. Only import content approved for the active account, its AI provider and any configured draft sharing. Company policy disabling shared folders also blocks new document imports.
