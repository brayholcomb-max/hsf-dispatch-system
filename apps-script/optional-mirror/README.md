# Optional: the Operations Backup mirror

**Deliberately NOT part of the one-authorization setup.**

`Mirror.gs` calls `SpreadsheetApp.create()` and writes cells. That needs the full
`https://www.googleapis.com/auth/spreadsheets` scope — read *and write* to your
Google Sheets.

The intake bridge only ever reads. Bundling the mirror into the same project
would have forced the source-reader authorization up to read-write, and the
setup guide would then have been claiming read-only access while shipping a step
that creates a spreadsheet. That is not a claim worth making for a convenience
feature.

So the mirror is a **separate, later, optional project**:

1. Create a second Apps Script project, e.g. **HSF Operations Backup**.
2. Paste `Mirror.gs`.
3. Use this manifest, which asks for what it actually needs:

```json
{
  "timeZone": "America/New_York",
  "dependencies": {},
  "exceptionLogging": "STACKDRIVER",
  "runtimeVersion": "V8",
  "oauthScopes": [
    "https://www.googleapis.com/auth/spreadsheets",
    "https://www.googleapis.com/auth/script.external_request",
    "https://www.googleapis.com/auth/script.scriptapp"
  ]
}
```

4. Store the same bridge secret with `setUpSecret` (copy that function across).
5. Run `createBackupSheet`, then `installMirrorTrigger`.

**The same data is available without this.** Operator → MORE → Data & export
gives you every table, and `/api/operator/mirror-export` returns the exact rows
this mirror would paste. The mirror is a convenience, not the backup of record.

Reference: Apps Script authorization scopes —
https://developers.google.com/apps-script/concepts/scopes
