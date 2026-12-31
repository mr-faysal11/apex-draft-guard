# Draft Guard 0.9.0

Oracle APEX dynamic action plug-in that saves unsaved form changes as a draft on the server and offers to restore them, for example after a session timeout, a closed browser or a crash.

Requires APEX 24.1 or later and Oracle Database 19c or later.

![Draft Guard](Screenshot%202026-12-31%20115838.png)

## Demo

[Try the demo](https://oracleapex.com/ords/r/workfortest/draft-guard-demo/login). Type any made-up name, no password. Do not enter real data.

## Status: beta

- **APEX 24.1.6, Oracle Database 19.3:** text field, Popup LOV and select list, including auto-save, restore, discard, create, update and a failed validation.
- **APEX 26.2.2, Oracle Database 23.26:** text field, date picker, cascading select lists, rich text editor and number field, including restore after a database error and separate drafts per record.

Not tested yet: APEX 24.2 and 26.1, multi-value items, and modal dialog pages. Please report problems under Issues.

## Install

1. Run `draft_guard_install.sql` in the application's parsing schema. It creates table `DRAFT_GUARD_DRAFTS` and package `DRAFT_GUARD`.
2. In App Builder, open Shared Components > Plug-ins > Import and import `dynamic_action_plugin_com_faisalmehmood_draft_guard.sql`.

## Add it to a form page

1. Create a dynamic action with the event **Page Load** and the true action **Draft Guard [Plug-In]**.
2. Set **Record Key Item(s)** to the primary key item, for example `P10_ID`, and turn on **Fire on Initialization** if your APEX version shows that setting.
3. Add a page process of type Execute Code, placed **before** the form's DML process:

   ```sql
   draft_guard.clear_draft(p_record_key => :P10_ID);
   ```

   Give it a server-side condition so that it runs for the Save, Create and Delete buttons only. It must come first because the DML process fills `P10_ID` for a new record.

With several key items, join the values with a colon in the same order as in the attribute: `:P10_A || ':' || :P10_B`.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| Save Interval | 10 seconds | Minimum 3. Nothing is sent while the user is not typing. |
| Record Key Item(s) | empty | Empty means one draft per user for the page. |
| Excluded Items | empty | Items never stored in a draft. |
| Keep Drafts For | 7 days | Expired drafts are not offered, and are deleted when any draft is next saved. |
| Show Status | Yes | Shows "Draft saved 10:42". Failures always show. |

To throw the draft away on Cancel, run this JavaScript before leaving the page: `draftGuard.discard()`. It returns a promise.

To change or translate a message, create a Text Message with **Used in JavaScript** on: `DRAFT_GUARD.FOUND`, `.CONFLICT`, `.PAUSED`, `.RESTORE`, `.DISCARD`, `.RESTORED`, `.PARTIAL`, `.SAVED`, `.FAILED`. `%0` is the time, count or field list.

## Security

- Drafts are stored as readable text in `DRAFT_GUARD_DRAFTS`. Restrict access to the table and exclude items you do not want stored.
- A user can only reach drafts saved under their own user name. Public (not signed in) pages get no drafts.
- Password, file, hidden and display-only items are never stored.
- Restored values are treated as typed input, so keep your page validations.
- `draft_guard.purge` deletes expired drafts. Schedule it if drafts must be removed on time even when nobody is saving.

## Uninstall

1. Remove the Draft Guard dynamic actions and the `clear_draft` page processes, then delete the plug-in from Shared Components.
2. Run these in the parsing schema. This deletes all stored drafts.

   ```sql
   drop package draft_guard;
   drop table draft_guard_drafts purge;
   ```

## Limits in 0.9.0

- Interactive Grids and file uploads are not saved.
- One draft per user, page and record. If the same record is open in two tabs, the last save wins.
- Changes from the last few seconds before a crash can be lost, up to the save interval.

## License

MIT. See [LICENSE](LICENSE).
