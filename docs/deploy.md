# Deploying to Cloud Run

Episodes live in a Cloud Storage bucket and Firestore, so they survive the
container. Sections 6 and 7 are what makes that true; without a `GCS_BUCKET` set
the service now **refuses to start** rather than filing episodes on a disk that
vanishes.

Project `go-de-internal-aherzberg`, region `europe-west4`, sign-in with a
`demo.goreply.de` account.

## 0. Re-authenticate

The local `gcloud` session has expired.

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
identity with two grants and nothing else.

```bash
gcloud iam service-accounts create podcast-run \
  --display-name="URL zu Podcast — Cloud Run runtime"

SA=podcast-run@go-de-internal-aherzberg.iam.gserviceaccount.com

# Gemini generateContent + the url_context tool, through Vertex AI.
gcloud projects add-iam-policy-binding go-de-internal-aherzberg \
  --member="serviceAccount:$SA" \
  --role="roles/aiplatform.user" 

# The app sends `x-goog-user-project` on the speech call, and the caller must
# hold serviceusage.services.use on the project named there. THIS is the grant
# that makes synthesis work; without it the speech call 403s.
gcloud projects add-iam-policy-binding go-de-internal-aherzberg \
  --member="serviceAccount:$SA" \
  --role="roles/serviceusage.serviceUsageConsumer" --condition=None
```

The storage and Firestore roles are granted in section 6, after the bucket
exists — `roles/storage.objectUser` is granted **on the bucket**, not on the
project.

## 3. Deploy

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

Create the bucket first (section 6) — with `GCS_BUCKET` unset the container
exits at startup on purpose, and with it set but the roles missing every episode
write fails.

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
  **silently** — no error, money already spent. Drop to 512 MiB once the
  length ceiling lands.
- `--iap` + `--no-allow-unauthenticated` — two independent locks: Cloud Run
  refuses everyone except IAP, and IAP refuses everyone except the granted
  account.

## 4. Let IAP reach the service, and let yourself in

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

## 5. Check it

```bash
gcloud run services describe url-zu-podcast --region=europe-west4 \
  --format='value(status.url, status.conditions[0].message)'
```

Open the URL. Expect: a Google sign-in, then the Aufnehmen screen after a few
seconds of cold start.

Then synthesize one real article and confirm three things no laptop can tell us:

1. **Seeking works through the login gate.** With the service URL in `$URL` and a
   real episode id in `$ID`:
   ```bash
   curl -s -o /dev/null -D - -H "Range: bytes=0-1023" "$URL/audio/$ID"
   ```
   Expect `206` and a `Content-Range` header. Phase 5's whole player depends on
   this; check it before building on it.
2. What a mid-job session expiry looks like to the page.
3. The URL on the phone, and added to the home screen.

## When something fails

Logs, most recent first:

```bash
gcloud run services logs read url-zu-podcast --region=europe-west4 --limit=50
```

**The auth error used to lie; now only half of it can.** A 403 deployed now
reports *"The server is not allowed to call this Google API"* — a missing role
or a disabled API from sections 1, 2 and 6. Only a 401 still says *"Google
credentials expired. Please run: gcloud auth application-default login"*, which
is right on a laptop and cannot happen in the container: it runs as a service
account, which does not expire. If you somehow see the expired-credentials card
on the deployed service, do not run that command — look for the real cause.

**A permission error from the bucket looks like a broken login.** The runtime
account holds `roles/storage.objectUser`, which allows objects but not
`storage.buckets.get`. The code never asks the bucket about itself for exactly
this reason; if you add code that calls `get_bucket()`, `bucket.exists()` or
`blob.reload()`, it will 403 and the message will point you at credentials that
are fine.

## 6. The episode bucket and Firestore

Without these, episodes go nowhere durable — the whole point of this section.

```bash
gcloud storage buckets create gs://go-de-internal-aherzberg-podcast --location=europe-west4 --uniform-bucket-level-access --public-access-prevention
```

Soft delete stays at its 7-day default. That is the only thing standing between
an accidental delete and paying for the synthesis again.

Firestore uses the **existing** `(default)` database (`europe-west1`, Native
mode). Do **not** create a second one: a project gets one free tier and it goes
to whichever database was created first. Confirm it, and protect it — the
database is shared with whatever else lives in this project:

```bash
gcloud firestore databases list --format='table(name,locationId,type)'
```

```bash
gcloud firestore databases update --database='(default)' --delete-protection
```

The collection is `podcast_episodes`, deliberately specific for the same reason.

Then the two roles the runtime account needs. `roles/storage.objectUser` is
granted **on the bucket**, not the project, and deliberately does not include
`storage.buckets.get`:

```bash
gcloud storage buckets add-iam-policy-binding gs://go-de-internal-aherzberg-podcast --member="serviceAccount:podcast-run@go-de-internal-aherzberg.iam.gserviceaccount.com" --role=roles/storage.objectUser
```

```bash
gcloud projects add-iam-policy-binding go-de-internal-aherzberg --member="serviceAccount:podcast-run@go-de-internal-aherzberg.iam.gserviceaccount.com" --role=roles/datastore.user --condition=None
```

## 7. Redeploying an already-configured service

Section 3's command again, with **one** change: `--update-env-vars` in place of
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
  and leaves the rest alone.
- **Repeat every other flag, even though a redeploy inherits them.** `gcloud run
  deploy` keeps settings you do not pass, so a shorter command works. It is
  still not worth relying on: dropping `--no-cpu-throttling` makes the app
  *appear to hang* mid-synthesis with the money already spent, and dropping
  `--memory=1Gi` kills the container silently on a long episode. Both failures
  look like a bug in the app rather than a missing flag. One long command
  removes the question.

Then check the settings actually survived — this is two seconds and it is the
only thing that would catch a silently throttled revision before an episode
does:

```bash
gcloud run services describe url-zu-podcast --region=europe-west4 --format='value(spec.template.metadata.annotations["run.googleapis.com/cpu-throttling"], spec.template.spec.containers[0].resources.limits.memory, spec.template.spec.serviceAccountName)'
```

Expect `false`, `1Gi`, `podcast-run@…`.

Then confirm the point of it all:

1. Make one real episode (~0,15–0,25 €).
2. `gcloud storage ls gs://go-de-internal-aherzberg-podcast/episodes/` shows one
   object.
3. The Firestore console shows one `podcast_episodes` document carrying the
   narration text.
4. Force a new revision, then reload the site and play the episode again:
   ```bash
   gcloud run services update url-zu-podcast --region=europe-west4 --update-env-vars WAKE=1
   ```
   Before this step the audio would have been gone.
5. Seeking still works — in the browser console on the deployed site, with a real
   episode key:
   ```javascript
   fetch('/audio/PASTE_KEY', {headers: {Range: 'bytes=0-1023'}}).then(r => console.log(r.status, r.headers.get('content-range')))
   ```
   Expect `206` and a `content-range`. The audio is fetched from the bucket into
   the container's own scratch precisely so this keeps working.
6. `GET /export` in the browser returns the records — that is the backup. Save
   the file somewhere; a lost Firestore document takes the title and the creation
   date with it, and those exist nowhere else.

## Not in this deploy, on purpose

- Verifying the signed identity token IAP sends. Two locks already stand between
  the internet and the app.
- Scheduled Firestore backups. `GET /export` plus a saved file is the
  proportionate answer for a few hundred sub-kilobyte records.
- Moving the per-chunk audio cache to the bucket. A job killed mid-synthesis
  re-pays; the chunk cache stays local and ephemeral.
- Any spending guard beyond the estimate shown before synthesis.
