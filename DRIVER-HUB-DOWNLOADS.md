# Executive dashboard and company downloads

## Deployment

The executive dashboard uses existing Firestore rules (admin/COO) and the existing `fleetList` callable. No Firestore rule changes are needed. Refresh fetches server counts; unavailable metrics are not represented as zero.

The existing official mod catalog remains in place, including its operations/game-scoped editor, archives, priority and change history. The ATS company files section is separate because their required/optional status, game version and Convoy load order have not been verified.

Before publishing the company files:

1. Verify Firebase Cloud Storage is enabled for `united-roads-freight.firebasestorage.app`. Upload the five original .scs files to the `private-company-downloads/` folder using their exact original filenames (see `functions/companyDownloads.js`). Do not upload the files to this public repository or GitHub Pages.
2. Ensure that objects in this prefix cannot be read or written directly by public/unauthenticated clients. Do not create or share Firebase permanent download-token links; remove any such tokens from the private objects and verify anonymous access is denied. Existing storage rules are not present in this repo: review the live rules before changing them, without relaxing any existing rules.
3. Give the existing leadership runtime service account only the necessary Cloud Storage object read permission for this private prefix/bucket. Do not grant public access or project-wide editor permissions.
4. Deploy the updated Firebase `manageLeadership` function using the existing authorized deployment workflow. The function reuses the existing membership check, exact file allowlist, byte-size and SHA-256 checks. It returns authenticated base64 data; it never issues a bearer download URL. The largest current file is approximately 5.9 MiB. No private binary files are in Git.
5. Verify with a CEO/COO, approved driver, pending applicant and signed-out browser; test downloads match original SHA-256; ensure non-executive navigation stays hidden and existing mod permissions are unchanged. Test ATS/ETS2 filtering and mobile layout. Do not claim in-game compatibility until tested with the official Convoy server.

Until storage setup/deployment is complete, the files are listed as awaiting upload or storage unavailable and cannot be downloaded. No live data or Firebase permissions were changed by this branch.

## Checks
Run `node --test functions/companyDownloads.test.js` for mocked storage and authorization checks. For changes to an uploaded file, update its exact byte count and SHA-256 in the allowlist and redeploy. Do not overwrite approved objects with unverified revisions.
