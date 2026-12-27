# Executive dashboard and company downloads

The executive dashboard uses existing Firestore rules (admin/COO) and the existing `fleetList` callable. Refresh fetches server counts; unavailable metrics are represented by a dash, not zero.

The existing official mod catalog remains in place, including its operations/game-scoped editor, archives, priority and change history. The five ATS company files are listed separately because their required/optional status, game version and Convoy load order have not been verified.

## Configure the Google Drive folder

1. Merge and publish this front-end change using the existing GitHub Pages workflow. No new Firebase Storage, Firestore rules, or callable deployment is required, provided the current `modsList` / `modsSave` / `modsArchive` callable is already deployed.
2. Sign in as an authorized executive or ATS operations manager and open Operations > Company Download Center > ATS.
3. Under URF company files, select **Set Google Drive folder link** and paste the URF Mods folder sharing URL provided by the owner. Save it.
4. The link is stored in the existing access-controlled official mod catalog (under the reserved ATS entry name `URF Official Server Mods (Google Drive)`). It is not embedded in this public repository. The special entry is excluded from the normal mod list, individual load-order and requirement counts. Authorized leadership can change or archive it. The five filenames are listed with a single official folder link; individual file links have not been supplied.
5. In Google Drive, set General access to **Restricted** if downloads are intended to be private, and explicitly grant viewer access to approved drivers' Google accounts. The authenticated Driver Hub limits discovery of the link, but cannot enforce permissions on Google Drive, revoke copied files, or stop recipients of public links from accessing them. Do not use “Anyone with the link” if privacy is required.
6. Verify the experience with a CEO/COO, approved driver, pending applicant and signed-out browser. Test the link with an actual authorized Google account and confirm a Google account without permission cannot open the folder. Test mobile layout, catalog filters and legacy mod records. Verify actual server mod requirements and Convoy compatibility separately.

No .scs files or private folder sharing URL are committed to the public GitHub repository. No live data or Firebase permissions are changed by this branch.
