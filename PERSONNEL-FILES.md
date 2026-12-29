# URF Employee Personnel Files
Read-only personnel dashboard, built on existing source records. Management > Employee Personnel Files; ordinary members use Driver Center > My Personnel File. Refresh fetches live data; edits remain in the existing source sections.

## Permissions
The manageLeadership callable checks authenticated approved membership, role, department and (for trainers) actual assigned training records before returning any file. CEO/COO/CHRO/HR see confidential disciplinary and activity history; operations leadership sees operational records only; department managers see matching department profiles and relevant training/fleet; trainers see assigned trainees' training summaries; other drivers see their own non-confidential data and request statuses. The list is scoped too. No new client database permissions or duplicate data. The new screen never returns raw source documents, PDFs, email addresses, UIDs or private HR notes to non-HR callers. Existing unrelated management screens/rules are unchanged and have not been re-audited as part of this feature.

## Sources and limitations
- Employee identity and orientation clearance from drivers; leadership title from leadership.
- Training records: only existing records; deleted training records cannot be recovered.
- Current fleet units require both document and UID linkage. Older fleet history only stores mutable name/ID snapshots; it remains available in Fleet Management, not attributed automatically in personnel files. W900 display is rank eligibility, not new enforcement.
- Handbook version metadata and acknowledgment records only, no PDF payloads.
- Issued awards, leave and promotion request statuses; HR-only discipline/history and request reason/review notes.
- No new performance review workflow or file attachments in this version. No edits or exports of private personnel records.
- Historical records already removed or not securely linked are not fabricated.
- Registry is unaffected. No migration or rule deployment is needed.
## Tests
node --test functions/personnel.test.js
Check the live member list as executive, then verify a non-HR member cannot access another member or confidential fields. Existing function deployment uses leadership.js.
