# Deploying to Cloud Run

First deploy is deliberately thin: the app still stores episodes on the
container's own disk, so **episodes disappear when the container stops**. That is
expected. The bucket and Firestore come next, once this works.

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
  iap.googleapis.com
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
  --role="roles/aiplatform.user" --condition=None

# The app sends `x-goog-user-project` on the speech call, and the caller must
# hold serviceusage.services.use on the project named there. THIS is the grant
# that makes synthesis work; without it the speech call 403s.
gcloud projects add-iam-policy-binding go-de-internal-aherzberg \
  --member="serviceAccount:$SA" \
  --role="roles/serviceusage.serviceUsageConsumer" --condition=None
```

Storage and Firestore roles are deliberately absent — nothing writes to either
yet.

## 3. Deploy

```bash
gcloud run deploy url-zu-podcast \
  --source . \
  --region europe-west4 \
  --service-account podcast-run@go-de-internal-aherzberg.iam.gserviceaccount.com \
  --no-allow-unauthenticated \
  --iap \
  --no-cpu-throttling \
  --min-instances=0 \
  --max-instances=1 \
  --memory=1Gi \
  --set-env-vars GOOGLE_CLOUD_PROJECT=go-de-internal-aherzberg,GOOGLE_CLOUD_LOCATION=global,GOOGLE_GENAI_USE_VERTEXAI=True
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

**One error message lies.** Any authorisation failure currently reports
*"Google credentials expired. Please run: gcloud auth application-default
login"* with a button to copy that command. Deployed, that command cannot help —
the container uses its own service account, which does not expire. If you see
it, the real cause is a missing role or a disabled API from steps 1–2. Fixing
that message is the first item of the next step.

## Not in this deploy, on purpose

- The bucket and Firestore — next step.
- Verifying the signed identity token IAP sends. Two locks already stand between
  the internet and the app; this is the third, and it belongs with the storage
  work.
- Any spending guard beyond the estimate shown before synthesis.
