# Handoff: how does the Expo app sign in to the deployed backend?

Written 2026-08-15. This is a **research task**, not a build task. Nothing in
the mobile app is blocked on it today — the app talks to a laptop on the LAN.
It becomes blocking the moment the app should reach the Cloud Run deployment.

Verify every claim below against the actual source before relying on it; this
is a snapshot of `deploy.sh` as of today.

## The question

The web frontend gets through the deployment's sign-in for free, because a
browser does it. A native Expo/React Native app has no such luck. **What is the
right way for the Expo app to authenticate against this backend, and what does
it cost to set up?**

Bring back a recommendation and the concrete steps, not code.

## What is actually deployed (verified in `deploy.sh`)

Not a login page in the app. The service is private and fronted by Google's
**Identity-Aware Proxy (IAP)**:

- Cloud Run service `url-zu-podcast`, region `europe-west4`, deployed with
  `--no-allow-unauthenticated --iap` (`deploy.sh:169-170`).
- IAP's service agent (`service-<projectNumber>@gcp-sa-iap.iam.gserviceaccount.com`)
  holds `roles/run.invoker` on the service — IAP is the only thing allowed to
  call it (`deploy.sh:180-183`).
- Individual humans are granted `roles/iap.httpsResourceAccessor` by email
  (`deploy.sh:187-189`). Single user in practice.
- The backend itself contains **no auth code at all** — no login route, no
  session, no token check. `backend/main.py` assumes whoever reached it is
  allowed to be there. Confirm this still holds.

So the app is not signing in *to the app*. It has to satisfy a proxy that sits
in front of it, and every request must carry proof.

## Why this is not just "add Google sign-in"

Two specifics worth checking early, because they shape the whole answer:

1. **`gcloud run deploy --iap` uses a Google-managed OAuth client.** The
   deploy script never creates an OAuth brand or client of its own. A native
   app normally needs a client ID of its own to mint an ID token for the
   correct audience. Whether that managed setup exposes a usable audience, or
   whether an own OAuth client / brand has to be created, is the first thing to
   establish — it decides whether this is an afternoon or a week.
2. **IAP expects an OIDC ID token, not an access token**, and typically in a
   specific header. Getting Google sign-in working in the app is only half the
   job; the token has to be the right *kind*, for the right *audience*, in the
   right *header*, and it has to be refreshed when it expires mid-session.

## Options to weigh (don't assume one — compare them)

- **Native OIDC through IAP.** Expo `AuthSession` or Google's native sign-in,
  minting an ID token for IAP's audience, attached to every request. Closest to
  today's setup; the audience question above decides its feasibility.
- **Drop IAP, use Cloud Run IAM directly.** Service stays private; the app
  presents an identity token that satisfies `roles/run.invoker`. Removes a
  layer, but changes how the *web* frontend gets in — check what breaks.
- **App-level auth in the backend.** Add a token check to FastAPI and open the
  service. Most work, most control, and it puts auth code into a codebase that
  currently has none.

For each: what has to be created in GCP, what changes in `deploy.sh`, what
changes in the backend, whether the existing web sign-in still works, and how
token refresh behaves during a long job.

## Constraints

- **Single user.** One person, one Google account. Nothing here needs to scale
  or support account management.
- **Don't build a login flow into the backend on your own initiative** — the
  project has deliberately had none. If an option requires it, say so and let
  the owner choose.
- **Development is unaffected.** Against a laptop the app uses plain HTTP with
  an ATS exception (see the Spike 1 plan). Don't complicate the local path.
- **Long jobs.** A synthesis run polls `/status` once a second for minutes. A
  token that expires mid-job must not kill it.

## What "done" looks like for this task

A short written recommendation: which option, why, what must be created in GCP,
what changes in `deploy.sh` and the app, and a rough sense of effort. No
implementation until the owner has picked.

## Related reading

- `docs/superpowers/specs/2026-08-15-expo-mobile-transition-brief.md` — the
  transition brief; auth is called out there as the one genuinely new piece of
  backend-adjacent work.
- `docs/superpowers/plans/2026-08-15-spike-1-background-audio.md` — the ATS
  exception and how the app reaches a local backend today.
- `deploy.sh` — the only place the deployment's auth is expressed.
