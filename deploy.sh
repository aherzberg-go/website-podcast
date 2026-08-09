#!/usr/bin/env bash
# Interactive Cloud Run deploy. See docs/deploy.md for what each step does
# and why. Only two things vary per colleague: the project and who gets in.
set -euo pipefail

REGION="europe-west4"
SERVICE="url-zu-podcast"
SA_NAME="podcast-run"
BUCKET_SUFFIX="podcast"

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

echo "==> Granting the runtime service account its two roles"
gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:$SA" \
  --role="roles/aiplatform.user" --quiet

gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:$SA" \
  --role="roles/serviceusage.serviceUsageConsumer" --condition=None --quiet

# Firestore documents. The (default) database must already exist — a project
# gets one free-tier database, so this script never creates one.
gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:$SA" \
  --role="roles/datastore.user" --condition=None --quiet

if gcloud storage buckets describe "gs://$BUCKET" >/dev/null 2>&1; then
  echo "==> Episode bucket already exists"
else
  echo "==> Creating the episode bucket"
  gcloud storage buckets create "gs://$BUCKET" \
    --location="$REGION" --uniform-bucket-level-access --public-access-prevention
fi

# On the bucket, not the project, and deliberately without storage.buckets.get:
# the app never asks the bucket about itself. See docs/deploy.md.
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" \
  --member="serviceAccount:$SA" --role=roles/storage.objectUser >/dev/null

echo "==> Deploying to Cloud Run"
gcloud beta run deploy "$SERVICE" \
  --source . \
  --region "$REGION" \
  --service-account "$SA" \
  --no-allow-unauthenticated \
  --iap \
  --no-cpu-throttling \
  --min-instances=0 \
  --max-instances=1 \
  --memory=1Gi \
  --set-env-vars GOOGLE_CLOUD_PROJECT="$PROJECT_ID",GOOGLE_CLOUD_LOCATION=global,GOOGLE_GENAI_USE_VERTEXAI=True,GCS_BUCKET="$BUCKET"

echo "==> Letting IAP reach the service"
NUM=$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')

gcloud run services add-iam-policy-binding "$SERVICE" \
  --region="$REGION" \
  --member="serviceAccount:service-$NUM@gcp-sa-iap.iam.gserviceaccount.com" \
  --role=roles/run.invoker --quiet

echo "==> Granting $IAP_USER access via IAP"
gcloud beta iap web add-iam-policy-binding \
  --resource-type=cloud-run --service="$SERVICE" --region="$REGION" \
  --member="user:$IAP_USER" --role=roles/iap.httpsResourceAccessor --quiet

URL=$(gcloud run services describe "$SERVICE" --region="$REGION" --format='value(status.url)')

echo ""
echo "Done. Service URL: $URL"
echo "Open it and sign in as $IAP_USER."
echo "If sign-in is refused, see the 'When something fails' section of docs/deploy.md —"
echo "the most common cause is an OAuth consent screen that needs to be set to External."
