# ATS-only transition — review before deployment

**Effective business direction:** American Truck Simulator only. Review this branch before merging; no database migration or deletion is included.

## Scope
- Public homepage and recruitment: ATS-only branding; monthly distance in miles and ATS-specific delivery counts, never the old combined total.
- Driver Hub: ATS-only application and event options, personal Trucky statistics, performance dashboard, and mod center. Existing non-ATS events remain in the archive view; existing application answers remain in authorized HR records.
- Staff recruitment: retire the European head opening and allow executives to open/close ATS Trainer and Recruiter positions independently. Existing opening flags are retained; new defaults are both paused. Old applications and settings fields remain stored.
- Fleet and departments: the official fleet catalog already contains ATS equipment (T680, Cascadia, W900 and dry vans) and the department allowlist already uses company-wide names. Preserve these, unit assignments and legacy records; do not infer equipment game from an arbitrary model string or reassign staff automatically.
- Leadership: suppress retired game-specific positions from the public directory and reject new titles referring to the discontinued game. Stored leadership records and roles remain intact; executives should review any legacy leadership assignment separately.
- Trucky sync: only request game ID 2 for distance, deliveries and driver statistics. The first ATS-only sync copies previously stored game-specific and combined statistics with their original timestamps/periods into legacy snapshots, retains existing fields via merge, and stops refreshing the retired metrics. No historical documents are deleted. Active driver count is still company membership, not a game-specific count.

## Review and release checklist
1. Review the draft PR and approve scope before merging into main.
2. On merge, the existing CI deploys manageLeadership; the Trucky sync runs on main only. Verify both Actions runs. The branch itself is not a production deployment.
3. New driver applications use the existing manageLeadership submission handler, including optional referrals; the visible form has no second-game question. The standalone driverApplication callable remains in use for applicant status; separately deploy its updated implementation with appropriate Firebase privileges to reject non-ATS submissions from older clients (the current CI intentionally deploys only manageLeadership). Do not share service account credentials.
4. Verify in the production browser after approval: public stats, applicant registration and status, HR review and approvals, class/road-test and training flow, driver performance, mod center, event archive, staff recruitment openings, and fleet assignments. Do not create real test applications without HR approval; use a test account/emulator where possible.
5. Inspect sample archived Trucky fields and historical application records; confirm the ATS sync shows only ATS jobs. No data has been migrated or deleted while preparing this branch.

## Validation performed locally
- 31 targeted tests passed (staff applications, mods, performance, referrals, leadership projection, fleet and layout).
- Full existing suite: 55 passed, 1 failed. The unchanged awards-catalog test expects 21 awards, but the unchanged catalog contains 27. This is unrelated to the transition; leave awards logic unchanged.
- Inline and changed external JavaScript syntax checks passed, and git diff --check passed.
- No live Firebase, Trucky, browser authentication, or deployment smoke test was performed.
