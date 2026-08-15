# Deploying to Cloud Run

Episodes live in a Cloud Storage bucket and Firestore, so they survive the
container being replaced. Without a `GCS_BUCKET` set the service **refuses to
start** rather than filing episodes on a disk that vanishes — that refusal is
the point of sections 3 and 4.

Project `go-de-internal-aherzberg`, region `europe-west4`, sign-in with a
`demo.goreply.de` account.

## The short version

```bash
./deploy.sh
```

It does everything below: APIs, service account, the four roles, the bucket, the
Firestore check, the deploy, IAP, and a read-back of the settings that fail
silently. It is safe to re-run — every step checks before it creates — so it is
also the redeploy path.

It asks as little as it can. The project defaults to whatever `gcloud` is
already pointed at, so Enter accepts it. For IAP it first looks up who already
has access: if somebody does, it lists them and asks only whether to add another
address — Enter leaves the grants alone. Only on a service nobody can reach yet
is an address required, because otherwise the deploy finishes with a site no one
can open.

The one thing it will not do is create a Firestore database. A project gets one
free-tier database, it goes to whichever was created first, and its region is
permanent; if none exists the script stops and tells you the command.

The rest of this document is the same thing by hand, and the reasoning the
script cannot carry.

## 0. Re-authenticate

```bash
gcloud auth login
```

## 1. Enable the APIs

```bash
gcloud config set project go-de-internal-aherzberg

gcloud services enable \
  aiplatform.googleapis.com \
  texttospeech.googleapis.com \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  logging.googleapis.com \
  iap.googleapis.com \
  storage.googleapis.com \
  firestore.googleapis.com
```

`texttospeech.googleapis.com` is load-bearing in an unusual way: there is no IAM
role for Text-to-Speech — verified, `roles/texttospeech.*` does not exist — so
enabling the API *is* the authorisation. Nothing is granted for it below.

## 2. Create the service account the app runs as

The default Cloud Run service account typically has broad rights over the whole
project. This app feeds arbitrary internet URLs into a model, so it gets its own
identity with the few grants it needs and nothing else.

```bash
gcloud iam service-accounts create podcast-run \
  --display-name="URL zu Podcast — Cloud Run runtime"
```

```bash
SA=podcast-run@go-de-internal-aherzberg.iam.gserviceaccount.com
```

Gemini `generateContent` plus the `url_context` tool, through Vertex AI:

```bash
gcloud projects add-iam-policy-binding go-de-internal-aherzberg --member="serviceAccount:$SA" --role="roles/aiplatform.user"
```

The app sends `x-goog-user-project` on the speech call, and the caller must hold
`serviceusage.services.use` on the project named there. **This** is the grant
that makes synthesis work; without it the speech call 403s:

```bash
gcloud projects add-iam-policy-binding go-de-internal-aherzberg --member="serviceAccount:$SA" --role="roles/serviceusage.serviceUsageConsumer" --condition=None
```

Episode metadata records, in Firestore:

```bash
gcloud projects add-iam-policy-binding go-de-internal-aherzberg --member="serviceAccount:$SA" --role=roles/datastore.user --condition=None
```

The fourth grant is on the bucket, not the project, so it lives in section 3.

## 3. The episode bucket and Firestore

Without these, episodes go nowhere durable — and the service will not start at
all.

```bash
gcloud storage buckets create gs://go-de-internal-aherzberg-podcast --location=europe-west4 --uniform-bucket-level-access --public-access-prevention
```

Soft delete stays at its 7-day default. That is the only thing standing between
an accidental delete and paying for the synthesis again.

```bash
gcloud storage buckets add-iam-policy-binding gs://go-de-internal-aherzberg-podcast --member="serviceAccount:$SA" --role=roles/storage.objectUser
```

`roles/storage.objectUser` is granted **on the bucket**, not the project, and
deliberately does not include `storage.buckets.get`. See "When something fails"
for why that shapes the code.

Firestore uses the **existing** `(default)` database (`europe-west1`, Native
mode). Do **not** create a second one: a project gets one free tier and it goes
to whichever database was created first, and a named second database would
split the library across two places for nothing. Confirm it:

```bash
gcloud firestore databases describe --database='(default)' --format='value(locationId,type)'
```

Then protect it — the database is shared with whatever else lives in this
project, and a lost record takes an episode's title and creation date with it:

```bash
gcloud firestore databases update --database='(default)' --delete-protection
```

The collection is `podcast_episodes`, deliberately specific for the same reason.
The cross-region hop from `europe-west4` costs a few milliseconds on documents
this small.

## 4. Deploy

```bash
gcloud beta run deploy url-zu-podcast \
  --source . \
  --region europe-west4 \
  --service-account podcast-run@go-de-internal-aherzberg.iam.gserviceaccount.com \
  --no-allow-unauthenticated \
  --iap \
  --no-cpu-throttling \
  --min-instances=0 \
  --max-instances=1 \
  --memory=1Gi \
  --set-env-vars GOOGLE_CLOUD_PROJECT=go-de-internal-aherzberg,GOOGLE_CLOUD_LOCATION=global,GOOGLE_GENAI_USE_VERTEXAI=True,GCS_BUCKET=go-de-internal-aherzberg-podcast
```

Why each of the unusual flags:

- `--no-cpu-throttling` — **without this the app appears to hang.** Synthesis
  runs in a background thread, and by default Cloud Run only gives the container
  a CPU while it is answering a request. The thread would freeze between polls.
- `--min-instances=0` — still scales to zero, so it costs nothing while idle.
  Polling keeps the container awake while a job runs.
- `--max-instances=1` — job state lives in this process's memory. A second
  container would answer `/status` for jobs it has never heard of.
- `--memory=1Gi` — memory scales with episode length: roughly six times the raw
  audio plus 75 MB. A 20-minute episode needs ~420 MB, so 512 MiB would fit but
  with only ~6 minutes of headroom, and exceeding it kills the container
  **silently** — no error, money already spent. Raising
  `config.MAX_EPISODE_SECONDS` or `config.AUDIO_SCRATCH_MB` means raising this
  too.
- `--iap` + `--no-allow-unauthenticated` — two independent locks: Cloud Run
  refuses everyone except IAP, and IAP refuses everyone except the granted
  account.

Then read the settings back. This is two seconds, and it is the only thing that
catches a silently throttled revision before an episode does:

```bash
gcloud run services describe url-zu-podcast --region=europe-west4 --format='value(spec.template.metadata.annotations["run.googleapis.com/cpu-throttling"], spec.template.spec.containers[0].resources.limits.memory, spec.template.spec.serviceAccountName)'
```

Expect `false`, `1Gi`, `podcast-run@…`.

## 5. Let IAP reach the service, and let yourself in

Paste these one at a time. `zsh` does not treat `#` as a comment when you paste
it interactively, so a copied comment line comes back as `command not found: #` —
harmless, but noisy.

IAP calls the service as its own service agent, and nothing else may:

```bash
NUM=$(gcloud projects describe go-de-internal-aherzberg --format='value(projectNumber)')
```

```bash
gcloud run services add-iam-policy-binding url-zu-podcast --region=europe-west4 --member="serviceAccount:service-$NUM@gcp-sa-iap.iam.gserviceaccount.com" --role=roles/run.invoker
```

Then the one human who may sign in — **substitute your real address**:

```bash
gcloud beta iap web add-iam-policy-binding --resource-type=cloud-run --service=url-zu-podcast --region=europe-west4 --member="user:YOUR.NAME@demo.goreply.de" --role=roles/iap.httpsResourceAccessor
```

`beta` is required. The stable track rejects `--resource-type=cloud-run` with
*"Valid choices are [app-engine, backend-services, forwarding-rule]"* — Cloud Run
as an IAP resource only exists on the beta track in SDK 556. Confirm the grant
landed with:

```bash
gcloud beta iap web get-iam-policy --resource-type=cloud-run --service=url-zu-podcast --region=europe-west4
```

An empty result (just an `etag`) means nobody has access yet.

**If the grant is refused, or sign-in says "You don't have access":** by default
IAP only admits accounts in the same organisation as the project. If
`demo.goreply.de` is a separate Workspace tenant, the OAuth consent screen has to
be switched to *External* once, in the console, and the grant re-run. That is the
most likely single point of failure in this whole document.

## 6. Check it

```bash
gcloud run services describe url-zu-podcast --region=europe-west4 \
  --format='value(status.url, status.conditions[0].message)'
```

Open the URL. Expect: a Google sign-in, then the Aufnehmen screen after a few
seconds of cold start.

Then synthesize one real article (~0,15–0,25 €) and confirm the things no laptop
can tell us:

1. **The episode survives the container.** Force a new revision, then reload the
   site and play the same episode from the Bibliothek:
   ```bash
   gcloud run services update url-zu-podcast --region=europe-west4 --update-env-vars WAKE=1
   ```
   This is the whole point of the bucket. Before it, the audio would be gone.
2. It really is in the bucket and Firestore:
   ```bash
   gcloud storage ls gs://go-de-internal-aherzberg-podcast/episodes/
   ```
   and one `podcast_episodes` document in the console, carrying the narration
   text — that is what the player's transcript reads.
3. **Seeking works through the login gate**, in the browser console on the
   deployed site with a real episode key:
   ```javascript
   fetch('/audio/PASTE_KEY', {headers: {Range: 'bytes=0-1023'}}).then(r => console.log(r.status, r.headers.get('content-range')))
   ```
   Expect `206` and a `content-range`. The audio is fetched from the bucket into
   the container's own scratch precisely so this keeps working; the player's
   waveform and chapter jumps rest on it.
4. **`/export` returns the records.** Save the file somewhere. Deleted bucket
   objects come back for seven days and everything measured from the audio can
   be recomputed, but a lost Firestore document takes the title and the creation
   date with it, and those exist nowhere else.
5. What a mid-job session expiry looks like to the page, and the URL on the
   phone, added to the home screen.

## 7. Redeploying

Section 4's command again, with **one** change: `--update-env-vars` in place of
`--set-env-vars`.

```bash
gcloud beta run deploy url-zu-podcast \
  --source . \
  --region europe-west4 \
  --service-account podcast-run@go-de-internal-aherzberg.iam.gserviceaccount.com \
  --no-allow-unauthenticated \
  --iap \
  --no-cpu-throttling \
  --min-instances=0 \
  --max-instances=1 \
  --memory=1Gi \
  --update-env-vars GCS_BUCKET=go-de-internal-aherzberg-podcast
```

Two things about that:

- **`--update-env-vars`, never `--set-env-vars`.** `--set` replaces the whole
  environment, so it would drop `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`
  and `GOOGLE_GENAI_USE_VERTEXAI`. `--update` adds or overwrites the one named
  and leaves the rest alone. (`deploy.sh` uses `--set` on purpose: it passes the
  complete set every time, so nothing can linger from an earlier revision. Add a
  new variable to the script, not by hand.)
- **Repeat every other flag, even though a redeploy inherits them.** `gcloud run
  deploy` keeps settings you do not pass, so a shorter command works. It is
  still not worth relying on: dropping `--no-cpu-throttling` makes the app
  *appear to hang* mid-synthesis with the money already spent, and dropping
  `--memory=1Gi` kills the container silently on a long episode. Both failures
  look like a bug in the app rather than a missing flag.

Then read the settings back, as in section 4.

## When something fails

Logs, most recent first:

```bash
gcloud run services logs read url-zu-podcast --region=europe-west4 --limit=50
```

**The container exits immediately on startup.** `GCS_BUCKET` is not set. That
refusal is deliberate — without it, episodes would be written to the container's
in-memory filesystem and disappear with no error at all. The log line says so.

**The auth error used to lie; now only half of it can.** A 403 on the deployed
service reports *"The server is not allowed to call this Google API"* — a
missing role from section 2 or 3, or a disabled API from section 1. Only a 401
still says *"Google credentials expired. Please run: gcloud auth
application-default login"*, which is right on a laptop and cannot happen in the
container: it runs as a service account, which does not expire. If you somehow
see the expired-credentials card on the deployed service, do not run that
command — look for the real cause.

**A bucket permission error looks like a broken login.** The runtime account
holds `roles/storage.objectUser`, which allows objects but not
`storage.buckets.get`. `backend/store_cloud.py` never asks the bucket about
itself for exactly this reason; if you add code that calls `get_bucket()`,
`bucket.exists()` or `blob.reload()`, it will 403 and the message will point you
at credentials that are fine.

**An episode plays but its transcript is empty.** It was made before the
narration was stored on the record. Nothing recovers it but re-synthesizing.

## Not in this deploy, on purpose

- Verifying the signed identity token IAP sends. Two locks already stand between
  the internet and the app.
- Signed URLs for the audio. They would work for anyone holding one, without
  signing in, which puts episodes outside the gate everything else here builds —
  and neither advantage usually claimed applies: egress costs the same, and
  seeking works either way.
- Scheduled Firestore backups. `/export` plus a saved file is the proportionate
  answer for a few hundred sub-kilobyte records.
- Moving the per-chunk audio cache to the bucket. A job killed mid-synthesis
  re-pays; the chunk cache stays local and ephemeral, which is what it is for.
- Any spending guard beyond the estimate shown before synthesis.
