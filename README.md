# Which protein still works after heating? (standalone)

The iEduBiofoundry protein-heat activity as a self-contained static site: no login, no server, no
learning sandbox. Built from `digital-biofoundry`
(`frontend/src/app/pages/learning-sandbox-activities/protein-heat/`, see its README) with
`tools/build-standalone.mjs`. Don't edit these files here; change them there and rebuild.

## Deploy with GitHub Pages

1. Create an empty GitHub repository, e.g. `iBioFoundry/protein-heat-lab`. GitHub Pages is free
   for public repositories; a private one needs a paid organization plan.
2. Push this folder to it:
   ```bash
   git init -b main
   git add .
   git commit -m "Protein heat activity, standalone build"
   git remote add origin https://github.com/iBioFoundry/protein-heat-lab.git
   git push -u origin main
   ```
3. On GitHub: **Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch:
   `main`, folder `/ (root)` → Save.** After a minute or two the site is at
   `https://ibiofoundry.github.io/protein-heat-lab/`.

The page needs internet access to `cdn.jsdelivr.net` (the Three.js 3D library) and to the site
itself. The first load downloads about 4 MB.

## URL options

Add these to the site address, e.g. `https://…/protein-heat-lab/?measures=0`.

| Option | What it does |
|---|---|
| `?measures=0` | Skips the before/after questions and rating cards. The lab, the reveal and challenge 2 still run. For demos and quick device checks, not study sessions |
| `?explore=1` | Lets kids drag, zoom and pan the 3D view (off by default: the camera is guided) |
| `?forms=AB` or `?forms=BA` | Fixes which knowledge-test version comes first: A = plant food, B = drying cloth. Without it, each session is assigned at random, which is what the study wants |
| `?recover=1` | Researcher screen instead of the activity: **Download all** / **Delete all** for every session saved in this browser |

Combine them with `&`, e.g. `?measures=0&explore=1`. The small **"Researcher log · download"** link at
the bottom-left of the activity saves the current kid's record at any moment.

## Before the session (each device)

1. Open the site once and play through to the first "All done" screen. Use `?measures=0`
   (`https://…/protein-heat-lab/?measures=0`) for a fast run without the questions.
2. When the browser asks whether the site may download files (Chrome asks on the second
   automatic download, Safari on the first), choose **Allow**. Otherwise a kid's file may be
   blocked on the day.
3. Open `https://…/protein-heat-lab/?recover=1` and choose **Delete all**, so the test run doesn't
   end up in the study data.

The 3D view is guided: kids can't drag or zoom it, but they can tap machines and use the "Whole lab"
and "Plate view" buttons (`?explore=1` allows free movement; see URL options).

## During the session

* **One kid per page load.** Open the site fresh for each kid (reload the tab, or close it and open
  the link again). Each load is a new session with its own id.
* When the kid taps **Finish** or **Next challenge →** on the "All done" screen, their record
  downloads automatically to the device's Downloads folder as
  `heat-test-<date>T<time>-<session>-phase1.json`.
* If they take the optional challenge 2, a second file (`…-phase2.json`) downloads when they tap
  **Finish** at its end. It contains everything in the phase-1 file plus challenge 2, so use the
  phase-2 file when both exist for a session.
* The record is also saved in the browser as the kid plays, so closing the tab early doesn't lose
  it (see "After the session").

## After the session (each device)

1. Collect the `heat-test-*.json` files from the Downloads folder.
2. Open `https://…/protein-heat-lab/?recover=1` and choose **Download all**. That one file holds every
   session saved on this device, including kids who didn't reach "All done". Keep it as the backup.
3. Then choose **Delete all** on the same screen, so the next class starts clean.

## The data

Each file is one kid's session, schema `protein-heat-1`:
* pre/post knowledge items, design task, mapping item, ratings
* every run with its derived scores
* challenge-2 answers, phase times and the event log

It contains **no names**. It's identified only by a random session id, plus the date and time in
the file name. Pair it with your consent records by device and time if you need to.

Nothing is sent anywhere: the page is static, and the record stays on the device until you collect
it. The question wording and scoring are described in the source repository
(`work/learning-sandbox-design/evaluation-plan.md` and the activity README).
