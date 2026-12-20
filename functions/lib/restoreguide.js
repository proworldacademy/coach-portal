/* The restore guide (owner, Dec 20, 2026; spec: the project page claude/backup-plan.md, point 8). It is written into the owners'
   Google Drive backup folder by lib/drivecopy.js, as a plain text file anyone can open, so the way back does not depend on GitHub,
   on a Claude chat or on anyone's memory. When the system changes, change this text and its DATE: a new file is written beside the
   old one. NOT TESTED YET: nobody has rebuilt the app from the backup following these steps. */
'use strict';
const DATE = '2026-12-20';
const TEXT = `PROWORLD: HOW TO REBUILD THE APP FROM THIS FOLDER
Written ${DATE}. Status: written, NOT YET TESTED by a real rebuild. Fix this file after the first test.

WHAT IS IN THIS FOLDER
  Database/<night>/           The whole database of that night (players, families, plans, attendance, messages, notes, settings).
  Sign-in accounts/<day>.json Who can sign in to the app, and how. No passwords.
  Code/coach-portal/*.bundle  The app's code with its whole history, one file per publish.
  Videos/<player>/            The stroke videos the coaches uploaded.
  This file.

WHO MAY OPEN THIS FOLDER
  The two owners only. The database holds every family's details, and its "settings" hold the keys the app uses to talk to
  other services (the AI, text messages, e-mail, phone notifications). Treat the folder like the keys to the building.

WHAT IS NOT HERE (and where it lives)
  Stripe (cards, payments, invoices): at Stripe. The app only holds the link to each customer. Cards cannot be copied out.
  The website: at Webflow.       The sales pipeline: at Pipedrive.
  Olivia's code (proworld-concierge) and the marketing tools (proworld-marketing-dashboard): on GitHub, not copied here yet.
  The Stripe secret key and the Firebase deploy key: the owners hold them. They are never written in this folder.

WHAT YOU NEED BEFORE YOU START
  1. A Google account that owns a Google Cloud / Firebase project (the old one, proworld-coach-portal, or a new empty one on the
     Blaze plan with Firestore, Authentication, Hosting, Functions and Storage switched on).
  2. A computer with git, Node.js 22, and the Firebase and Google Cloud command line tools (firebase-tools, gcloud).
  3. The Stripe secret key (from the Stripe dashboard, Developers, API keys).

THE ORDER
  1. THE CODE. Download the newest file from Code/coach-portal/. Then:
         git clone 2026-12-20-abc1234.bundle coach-portal        (use the real file name)
     You now have the whole repository. To keep working with it on GitHub or anywhere else: create an empty repository there and
     "git push --all" to it.
  2. THE DATABASE. Download the newest folder from Database/ whose files include one ending in ".overall_export_metadata" (that
     marks a night that finished). Upload the folder to a Cloud Storage bucket of the project, then:
         gcloud firestore import gs://<bucket>/<night-folder> --project <project>
     This brings back every record and every setting, the keys kept in "settings" included.
  3. THE CODE GOES LIVE. In the coach-portal folder:
         npm install --prefix functions
         npm test --prefix functions                 (must end with 0 failed)
         firebase functions:secrets:set STRIPE_SECRET_KEY --project <project>      (paste the Stripe key when asked)
         firebase deploy --project <project>          (publishes the engine, the pages, the database rules and the storage rules)
     If the project is new, first replace the project name "proworld-coach-portal" where the code names it (search the code for
     it: .firebaserc, the pages' Firebase settings, functions/lib/backup.js, storage.rules).
  4. THE SIGN-INS. Passwords are never in a backup. The two owner sign-ins are created by hand in Firebase Authentication (Google
     sign-in works at once for the same Google accounts). Everyone else uses "Forgot password" or Google sign-in; their e-mail on
     the staff list or the family record is what gives them access, and that list came back with the database. The file in
     Sign-in accounts/ tells you who had an account. If the project is new, the two owners' new account ids must be written where
     the code lists the owners (search the code for "OWNERS" in functions/lib/admin.js, firestore.rules and storage.rules).
  5. THE VIDEOS. Upload the Videos/ folders into the project's Storage bucket under clips/<player>/, same file names.
  6. OTHER SERVICES. Stripe needs nothing: customers, cards and plans are still at Stripe and the database still holds their ids.
     If the project changed (so the site has a new address): in JustCall, point the webhook for incoming texts at the new
     address, <site>/api/sms/webhook, and give the new address to anyone who had the old one.
  7. CHECK. Open the site, sign in as an owner: the Dashboard shows the players; Admin, Players shows plans read from Stripe;
     a coach sees a roster. Then switch the nightly backup back on (Dashboard, Backup: connect this folder again).

WHAT RUNS BY ITSELF AFTER THE REBUILD
  The engine's nightly jobs (billing, reminders, this backup) come back with step 3. Nothing has to be scheduled by hand.
`;
module.exports = { DATE, TEXT, NAME: `READ ME FIRST - how to rebuild (${DATE}).txt` };
