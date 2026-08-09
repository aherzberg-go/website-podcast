#!/usr/bin/env bash
# Interactive Cloud Run deploy — everything, in one run. See docs/deploy.md for
# what each step does and why. Only two things vary per colleague: the project
# and who gets in.
#
# Safe to re-run: every step checks before it creates, so this doubles as the
# redeploy path. The one thing it never creates is a Firestore database — a
# project gets one free-tier database and its region is permanent, so that
# choice stays with a human.
set -euo pipefail

REGION="europe-west4"
SERVICE="url-zu-podcast"
SA_NAME="podcast-run"
# Bucket names are globally unique, so the project id carries that weight.
BUCKET_SUFFIX="podcast"
MEMORY="1Gi"

read -rp "Google Cloud project id: " PROJECT_ID
read -rp "Email address to grant access via IAP: " IAP_USER

echo "==> Using project $PROJECT_ID"
gcloud config set project "$PROJECT_ID"

if ! gcloud auth list --filter=status:ACTIVE --format='value(account)' | grep -q .; then
  echo "==> No active gcloud session — signing in"
  gcloud auth login
fi

echo "==> Enabling required APIs"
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

SA="$SA_NAME@$PROJECT_ID.iam.gserviceaccount.com"
BUCKET="$PROJECT_ID-$BUCKET_SUFFIX"

if gcloud iam service-accounts describe "$SA" >/dev/null 2>&1; then
  echo "==> Runtime service account already exists"
else
  echo "==> Creating runtime service account"
  gcloud iam service-accounts create "$SA_NAME" \
    --display-name="URL zu Podcast — Cloud Run runtime"
fi

echo "==> Granting the runtime service account its four roles"
# Gemini generateContent + the url_context tool, through Vertex AI.
gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:$SA" \
  --role="roles/aiplatform.user" --quiet >/dev/null

# The app sends x-goog-user-project on the speech call, and the caller must hold
# serviceusage.services.use on the project named there. THIS is what makes
# synthesis work; without it the speech call 403s. There is no IAM role for
# Text-to-Speech itself — enabling the API is the authorisation.
gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:$SA" \
  --role="roles/serviceusage.serviceUsageConsumer" --condition=None --quiet >/dev/null

# Episode metadata records, in Firestore.
gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:$SA" \
  --role="roles/datastore.user" --condition=None --quiet >/dev/null

echo "==> Checking the Firestore database"
# Never created here. A project gets one free-tier database, it goes to whichever
# was created first, and its region cannot be changed afterwards.
DB_LOCATION=$(gcloud firestore databases describe --database='(default)' \
  --format='value(locationId)' 2>/dev/null || true)
if [ -z "$DB_LOCATION" ]; then
  echo "    No (default) Firestore database in $PROJECT_ID."
  echo "    Create one ONCE, in Native mode, then re-run this script:"
  echo "      gcloud firestore databases create --database='(default)' --location=eur3 --type=firestore-native"
  echo "    The region is permanent, and the free tier goes to the first database"
  echo "    created in the project — so make this choice deliberately."
  exit 1
fi
echo "    Found (default) in $DB_LOCATION"

# The only thing between a stray console click and a library that cannot be
# rebuilt: the audio could be re-synthesized, the titles and dates could not.
gcloud firestore databases update --database='(default)' --delete-protection --quiet >/dev/null
echo "    Delete protection on"

if gcloud storage buckets describe "gs://$BUCKET" >/dev/null 2>&1; then
  echo "==> Episode bucket already exists: gs://$BUCKET"
else
  echo "==> Creating the episode bucket gs://$BUCKET"
  # Soft delete stays at its 7-day default — the only thing standing between an
  # accidental delete and paying for the synthesis again.
  gcloud storage buckets create "gs://$BUCKET" \
    --location="$REGION" --uniform-bucket-level-access --public-access-prevention
fi

# On the bucket, not the project, and deliberately WITHOUT storage.buckets.get:
# the app never asks the bucket about itself, because it is not allowed to. See
# docs/deploy.md.
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" \
  --member="serviceAccount:$SA" --role=roles/storage.objectUser --quiet >/dev/null

echo "==> Deploying to Cloud Run"
# Every flag is passed on every run, including a redeploy. `gcloud run deploy`
# would inherit the ones left out, but two of them fail silently if it ever did
# not: without --no-cpu-throttling the app appears to hang mid-synthesis with
# the money already spent, and too little --memory kills the container with no
# error at all. Both look like a bug in the app rather than a missing flag.
#
# --set-env-vars, not --update-env-vars: this script passes the complete set, so
# the deployed environment is exactly what is written here and nothing lingers
# from an earlier revision. Adding a variable by hand and then re-running this
# would drop it; add it here instead.
gcloud beta run deploy "$SERVICE" \
  --source . \
  --region "$REGION" \
  --service-account "$SA" \
  --no-allow-unauthenticated \
  --iap \
  --no-cpu-throttling \
  --min-instances=0 \
  --max-instances=1 \
  --memory="$MEMORY" \
  --set-env-vars GOOGLE_CLOUD_PROJECT="$PROJECT_ID",GOOGLE_CLOUD_LOCATION=global,GOOGLE_GENAI_USE_VERTEXAI=True,GCS_BUCKET="$BUCKET"

echo "==> Letting IAP reach the service"
NUM=$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')

gcloud run services add-iam-policy-binding "$SERVICE" \
  --region="$REGION" \
  --member="serviceAccount:service-$NUM@gcp-sa-iap.iam.gserviceaccount.com" \
  --role=roles/run.invoker --quiet >/dev/null

echo "==> Granting $IAP_USER access via IAP"
gcloud beta iap web add-iam-policy-binding \
  --resource-type=cloud-run --service="$SERVICE" --region="$REGION" \
  --member="user:$IAP_USER" --role=roles/iap.httpsResourceAccessor --quiet >/dev/null

echo "==> Confirming the settings that fail silently"
# Read back rather than trust the deploy: a throttled revision gives no error,
# it just stops synthesizing between polls.
read -r THROTTLING DEPLOYED_MEMORY DEPLOYED_SA DEPLOYED_BUCKET <<<"$(
  gcloud run services describe "$SERVICE" --region="$REGION" --format='value(
    spec.template.metadata.annotations["run.googleapis.com/cpu-throttling"],
    spec.template.spec.containers[0].resources.limits.memory,
    spec.template.spec.serviceAccountName,
    spec.template.spec.containers[0].env.filter("name:GCS_BUCKET").extract("value").flatten()
  )'
)"
echo "    cpu-throttling=$THROTTLING (want false)"
echo "    memory=$DEPLOYED_MEMORY (want $MEMORY)"
echo "    service account=$DEPLOYED_SA"
echo "    GCS_BUCKET=$DEPLOYED_BUCKET"
if [ "$THROTTLING" != "false" ] || [ "$DEPLOYED_MEMORY" != "$MEMORY" ] \
   || [ "$DEPLOYED_BUCKET" != "$BUCKET" ]; then
  echo ""
  echo "!!! The deployed settings are not what was asked for. Do not synthesize"
  echo "!!! anything until this is sorted — see docs/deploy.md section 4."
  exit 1
fi

URL=$(gcloud run services describe "$SERVICE" --region="$REGION" --format='value(status.url)')

echo ""
echo "Done. Service URL: $URL"
echo "Open it and sign in as $IAP_USER."
echo ""
echo "Episodes now live in gs://$BUCKET and Firestore ($DB_LOCATION), so they"
echo "survive the container. Confirm that once: make an episode, force a new"
echo "revision, and play it again — docs/deploy.md section 7."
echo ""
echo "If sign-in is refused, see the 'When something fails' section of docs/deploy.md —"
echo "the most common cause is an OAuth consent screen that needs to be set to External."
