# PNN bag scanner and live list

Phone web app for Project Night Night (Dec 14, 2026). Each bag's QR code holds only its bag ID (PNN26-xxxxx).
Volunteers scan bags through four statuses; a live list colors every bag by where it is.

## Stations
- **Hand out**: bag goes to a bagger -> Shopping
- **Filled**: bagger hands it back with items -> Filled
- **Quality check**: checked -> Complete
- **Look up**: shows a bag's status, changes nothing
- **Live list**: every bag as a colored tile, grouped by organization, with totals, filters, search by bag # or code,
  "Out shopping more than 15 minutes", and "Fit to screen" for a TV or laptop. Tap a tile to fix a status.

Scanning rules: same status again = amber "Already…", no change. Skipping ahead (e.g. Filled before Shopping) is
recorded with an amber note. Going backwards is refused (red) unless the volunteer taps "Set back". Undo last on every
scan screen. If the camera won't start: "Take photo" or type the 5-character code.

## Files
index.html, style.css, app.js (screens), store-demo.js (made-up bags, one device), store-firebase.js (live),
config.js (Firebase settings), sw.js (keeps the app opening on bad wifi), vendor/jsQR.js (QR reader),
firestore.rules (security rules template), tools/build_preview.py (one-file demo for claude.ai).

## Privacy
No names ever go to the scanner or Firebase. The roster upload (Setup > Bag list) reads the "Labels 2026" CSV on
the organizer's computer and sends only bag ID, bag number and organization. The code itself has no data in it,
so it can live in a public GitHub repo.

## Going live (Firebase free "Spark" plan, no card)
1. console.firebase.google.com > Add project (e.g. "pnn-scanner"); Analytics off.
2. Databases & Storage > Firestore > Create database (Standard edition, production mode, a US location).
3. Security > Authentication > Get started > Sign-in method > Anonymous > Enable (leave Auto clean-up off).
4. Firestore > Rules: paste firestore.rules with the event key filled in > Publish.
5. Project settings > General > Your apps > Web (</>) > register app > copy the firebaseConfig into config.js.
6. Host the folder (GitHub Pages: public repo, Settings > Pages > Deploy from branch main / root).
7. Open https://<site>/#k=<event key>&v=setup, load the "Labels 2026" CSV, print the station QR codes.

Free-plan budget per day: 50,000 reads, 20,000 writes. A full event is about 11,000 writes (status + log per scan)
and roughly 5,500 reads per live-list screen plus one read per scan, so keep it to about 5 live-list screens.
"Set every bag back to Not started" starts a new round (cheap); the old round stays in the log.
