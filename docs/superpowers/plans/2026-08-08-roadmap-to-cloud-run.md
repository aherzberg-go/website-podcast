# Roadmap to Cloud Run — revised ordering

**Supersedes the phase ordering in `2026-08-07-podcast-reader-roadmap.md`.** That document's
per-phase descriptions still hold; its *order* and its principle 5 ("deployment is last and
changes almost nothing") do not. Phases 1 and 2 are done.

**End goal:** the app deployed on Cloud Run, signed in with the user's own Google account through
IAP, episode audio in a Cloud Storage bucket, episode metadata in Firestore, and usable on a phone.

---

## The ordering principle that changed

The old plan built every feature locally and deployed at the end. That is wrong here, because a
laptop hides four things this app depends on: storage that survives, a filesystem that persists,
free instant egress, and no identity layer. Phases 5, 6 and 8 each have failure modes that only
appear once deployed. Building them all first means discovering four independent deployment
surprises in one sitting, on top of the service-account surprise below.

**So: deploy early and thin, then build features against the real thing.**

The one genuinely irreversible-feeling decision, Firestore's location, turns out not to be: a
database can be deleted and its ID reused after five minutes. Since the irreplaceable half of an
episode is the MP3 in a different product, recovering from a wrong region is a chore, not a loss.

---

## Step 0 — pre-deploy fixes

One sitting. All in code that already exists, and each one is harder once a later phase depends on
the current shape. None of these belongs to a phase.

- **`uv.lock` is gitignored and untracked.** Without it in the build context the container build
  fails outright, so the deploy cannot even be attempted. It is also the only thing making the
  deployed dependency set equal to the one 165 tests passed against. Commit it.
- **A `.gcloudignore`**, or the 59 MB virtualenv and the user's own episodes get baked into the
  image.
- **One job at a time, globally.** Three lines. On the planned single-container deployment two
  concurrent jobs at ~351 MB each exceed even a 1 GiB instance, and both die. It also makes a
  later batch queue correct for free.
- **`Cache-Control: no-cache` on `/` and `/static`.** Without it the browser keeps a stale copy of
  `app.js` for roughly two days after a deploy — a page mixing new markup with old behaviour, and
  no reason to suspect caching.
- **A live playback bug:** playing an episode and then pressing Start or "Neue URL" stops the audio
  and removes the element from the page. The shared `<audio>` element must sit outside anything a
  render function replaces.
- **`text` out of the `/status` payload.** The whole narration is currently re-sent every second.
- Timezone-correct dates (Europe/Berlin, not the server's idea of today), and `url`/`voice` on the
  job record so a retry resumes the right article.

## Step 1 — deploy, deliberately temporary

Deploy with the **filesystem** store still in place, accepting for a day or two that episodes
vanish when the instance stops. The point of this step is to retire risk, not to keep data.

```
gcloud run deploy --iap --no-allow-unauthenticated \
  --no-cpu-throttling --min-instances=0 --max-instances=1 --memory=1Gi
```

Region: `europe-west1` or `europe-west4` (both cheaper than Frankfurt for no difference anyone
here would notice), unless an org policy pins resource locations — check before writing the
command.

**The part most likely to fail is not IAP, it is the service account.** Locally the app uses the
user's own `gcloud` credentials. Deployed, it uses the container's service account, which needs
Vertex AI access, the Text-to-Speech API enabled, and permission to use the project named in the
`x-goog-user-project` header. If any is missing, the app reports *"Google credentials expired.
Please run: gcloud auth application-default login"* and offers a button to copy that command —
an instruction that cannot possibly help and points away from the cause. Fix the message as part
of this step.

Also here: verify the signed identity token IAP sends, rather than trusting the plain email header.
Google is explicit that the plain headers are forgeable by anything reaching the service off the
IAP path. Skip verification only when the Cloud Run environment variable is absent, never behind an
opt-out flag — a flag is how this kind of gate fails open.

**Three measurements no laptop can make, in this order:**

1. A byte-range request against `/audio/…` through IAP, confirming `206` and a `Content-Range`.
   Phase 5's entire seek UI rests on this. Do it before building seek.
2. What a real mid-job session expiry looks like to the page — a `401`, or a redirect serving HTML
   where JSON was expected.
3. The service URL on the phone, and as a home-screen icon. Whether a home-screen web app shares
   the login cookie with Safari is undocumented; worst case it is a sign-in per launch.

Risk retired: identity, ffmpeg in a container, the runtime service account, and range requests
through the login gate. All four are invisible locally.

## Step 2 — bucket and Firestore. The end goal is met here.

One single-region bucket and one Firestore database in the same region as the service, with delete
protection on. The storage seam built in Phase 1 already isolates this; it needs a branch, not a
new abstraction layer.

**Audio is served by the server, not by temporary public links.** The server fetches the object
into its own scratch space on first request and serves it the same way it serves a local file
today, so byte-range seeking keeps working with no new code. Signed links were considered and
rejected: they would place episode audio outside the login gate — a URL that works for anyone
holding it — in exchange for benefits that do not exist (egress costs the same either way, and
range requests work either way).

Add a plain `GET /export` returning every metadata record as one JSON file. Firestore's scheduled
backups cost storage and live in the same region as the database they protect; for a few hundred
sub-kilobyte records, a file the user saves when they think of it is the proportionate answer.
Deleted bucket objects are recoverable for seven days by default.

## Step 3 — content step: language, titles, chapters

First feature phase, because it is the only one that needs live API calls and real money, and
because it changes what is *in* the metadata records — so it must land before the library reads
them and before the library holds anything worth keeping.

Existing episodes keep their URL-slug titles and have no chapters, and re-pasting the URL does
nothing today because the store short-circuits before any model call. Rather than versioning cache
keys, delete the handful of pre-existing episodes and add the `force` flag that Phase 5's
"Neu synthetisieren" button needs anyway.

## Step 4 — cost gate

Before the library and before batch. **No Google-side spending cap covers Cloud Text-to-Speech**,
which is where most of the money goes, so this is the only real guard. It is also where the
episode-length ceiling lives.

Pair it with a project budget alert. Alerts only — the automated "cut off billing" pattern can
irretrievably delete resources, and the preview spending caps cannot touch the service that
dominates this bill.

## Step 5 — player and library, written mobile-aware

Two rules make the mobile step cheap instead of a rewrite, and both are known now:

1. The audio element and the mini-player live outside every subtree a render function replaces.
2. A single module-level "now playing" object is the source of truth, not the audio element's own
   `src`.

Also here: the empty-library text currently promises episodes are "auf der Platte", which will not
be true once deployed.

## Step 6 — mobile

Immediately after the player, not last. The 720px layout is already written in `app.css` and the
tab bar and mini-player drop in as siblings of the main content with no restructuring, so moving
it earlier costs nothing — and the phone is the reason for deploying at all.

## Step 7 — batch, only if wanted

Cloud Run stops the instance based on request traffic, so a twenty-URL batch stops when the tab
closes. That is materially worse than for a single article. Ship it browser-driven with that
constraint stated in the UI, or do not ship it. A queue plus a second deployable service is not
worth it for one user.

## Dropped

- **Phase 7 (Nutzung / usage screen) — dropped.** It is the one whole phase that serves nothing in
  the end goal. It needs a third durable data shape purely to count cache hits, and produces charts
  for one user who already sees the cost on every finished episode and whose real spending guard is
  step 4. `GET /export` plus a spreadsheet answers any question that actually comes up.
- **The bucket-backed chunk cache** — confirmed with the user: a killed job re-pays ~0.26 €. The
  old roadmap's risk table promises the chunk cache rescues an interrupted deployed job; that
  promise is false and must be removed rather than left in writing.
- **The streaming-encode memory optimisation** — at 1 GiB with one job at a time, the measured
  351 MB fits comfortably. Revisit only for hour-plus episodes.
- Signed URLs and everything they drag in; per-user scoping and a users table; a load balancer, a
  custom domain, session affinity, a minimum instance; spend-cap billing automation; image cleanup
  policies; Firestore scheduled backups; an event log.

---

## Decisions the user has to make

| | Recommendation |
|---|---|
| Which Google account signs in | The **reply.de work account**. A personal Gmail needs a project-level consent-screen change and may be blocked outright by corporate policy. Consequence: the phone browser profile has to be signed into the work account. |
| Region | `europe-west1` or `europe-west4`. Data stays in the EU; Frankfurt costs more for latency nobody will notice. Check for a location org policy first. |
| Text and speech endpoints | Currently `global`. Moving both to EU endpoints is one constant each, but whether the article-fetching tool behaves identically there is undocumented — so it needs a probe, not a config edit. Data-handling decision, not a technical one. |
| Instance memory | **1 GiB.** At 512 MiB a long article is killed silently: the progress card vanishes, the form resets, and nothing says why. Roughly doubles a very small bill. |
| Listening position on two devices | Keep it in the browser for now. The laptop and the phone will disagree about what has been heard. Promoting it to the episode record later is one line, because every metadata field already tolerates being absent. |
