# Recommendation: how the Expo app signs in to the deployed backend

Answer to `2026-08-15-mobile-auth-handoff.md`. Written 2026-08-15. Research
only — nothing was changed in `deploy.sh`, the backend, or the cloud project.

## The recommendation in one line

**Keep IAP. Create one OAuth client per mobile platform, allowlist those client
IDs on the IAP resource, and have the app send a Google ID token as
`Authorization: Bearer …` on every request.** Roughly an afternoon. The backend
does not change, and the web app is completely unaffected.

## Why this is the answer, and not one of the others

The handoff's first worry — that `--iap` uses a Google-managed OAuth client
whose credentials you do not own, so you cannot mint a token for it — is real,
but it has an official escape hatch that was not on the options list:

IAP has a per-resource setting, `accessSettings.oauthSettings.programmatic_clients`,
which is a list of OAuth client IDs whose ID tokens IAP will accept. It exists
precisely for applications that use the Google-managed client for the browser
flow and still need non-browser access. Google's own migration guide says so
directly: applications already protected by IAP that move to the Google-managed
client "can configure programmatic access … by allowlisting OAuth 2.0 clients."

So: no OAuth brand to create, no custom client fronting IAP, no change to how
the browser signs in. You add a client ID to a list.

I confirmed against the live project rather than the docs alone:

- The service exists at `https://url-zu-podcast-wlnt7xhvca-ez.a.run.app`.
- `gcloud beta iap settings get --resource-type=cloud-run --region=europe-west4
  --service=url-zu-podcast` returns the IAP resource with **no** `accessSettings`
  at all — the default Google-managed setup, nothing to undo.
- The project sits under an organization (`920701703340`), which is what makes
  the Google-managed client legal for the browser in the first place.
- **The GA `gcloud iap settings` commands do not know `cloud-run`** — only the
  `beta` ones do. `gcloud iap settings get --resource-type=cloud-run` fails with
  "Invalid choice". Anything written for this has to say `gcloud beta`, the same
  way `deploy.sh` already does for `gcloud beta iap web add-iam-policy-binding`.

I also re-checked the two claims the handoff asked to verify: the backend still
contains no HTTP auth of any kind (`backend/main.py` has no middleware and no
token check; the only "auth" in the backend is outbound Google credentials for
the TTS API), and `deploy.sh` still deploys with `--no-allow-unauthenticated
--iap`, grants IAP's service agent `run.invoker`, and grants one human
`roles/iap.httpsResourceAccessor`.

### The two rejected options, briefly

**Drop IAP, use Cloud Run IAM directly.** This does not work for a native app,
and not for a fixable reason. Cloud Run IAM wants an ID token whose audience is
the *service URL*. Google will only issue a user an ID token whose audience is
an *OAuth client ID*. Closing that gap needs a service account — which means
shipping a service account key inside the app, on a phone, with no way to
rotate it. Rejected on that alone, before even asking what it does to the web
frontend (it would break the browser sign-in and leave the service reachable by
anything holding a token).

**App-level auth in the backend.** Works, and is genuinely small (verify a
Google ID token, check the email is yours, reject everything else — well under
50 lines). But it means opening the service to the public internet and making
your own code the only thing between the world and a button that spends money,
in a codebase that has deliberately had no auth. Not worth it when the
allowlist option costs an afternoon and adds no code. **Your call if you
disagree** — the handoff asked me not to take this one on my own initiative,
and I have not.

## What has to be created in GCP

All of it in the console or in one `gcloud` run; nothing here costs money — IAP
has no per-request charge and OAuth clients are free.

1. **OAuth consent screen**, if the project does not have one, set to *Internal*.
   One-time, org-internal, no Google verification review.
2. **One OAuth client per platform you will actually run on** — an *iOS* client
   (bundle id) and, if Android is ever in scope, an *Android* client (package
   name + signing SHA-1). These are public clients: no secret, PKCE. Note the
   client IDs. Web/dev builds through Expo Go would additionally need a *Web*
   client; see the caveat below.
3. **Allowlist those client IDs on the IAP resource:**

   ```bash
   gcloud beta iap settings get --resource-type=cloud-run \
     --region=europe-west4 --service=url-zu-podcast \
     --project=go-de-internal-aherzberg > iap-settings.yaml
   ```

   then add to that file:

   ```yaml
   accessSettings:
     oauthSettings:
       programmaticClients:
         - IOS_CLIENT_ID.apps.googleusercontent.com
   ```

   and apply it:

   ```bash
   gcloud beta iap settings set iap-settings.yaml --resource-type=cloud-run \
     --region=europe-west4 --service=url-zu-podcast \
     --project=go-de-internal-aherzberg
   ```

4. **Nothing about who may get in changes.** Your account already holds
   `roles/iap.httpsResourceAccessor`; the allowlist decides which *app* may
   present a token, not which *person*.

## What changes in `deploy.sh`

One idempotent block, in the same style as the existing IAP grant: read the
settings, add the client ID if it is missing, write them back. It needs the
client IDs from step 2, so it is best expressed the way `IAP_USER` already is —
a variable that, when empty, prints "programmatic access unchanged" and does
nothing. A redeploy must not silently wipe the allowlist, which is why this has
to be a read-modify-write and not a blind `set`.

## What changes in the backend

Nothing. IAP still terminates authentication in front of the container.

## What changes in the app

- `expo-auth-session`'s Google provider. On native it defaults to the
  authorization-code flow with PKCE and picks `iosClientId`/`androidClientId`
  automatically, then exchanges the code itself and hands back `id_token` plus a
  refresh token. The redirect URI is `<bundle-id>:/oauthredirect`.
- Every API call gets `Authorization: Bearer <id_token>`.
- **Audio playback works.** `expo-audio`'s source object takes a `headers` map
  and forwards it to `AVURLAsset` on iOS, so `/audio/{id}` streams with the same
  bearer token. This was the one thing that could have quietly sunk the whole
  approach.

### Token refresh during a long job

ID tokens last about an hour. A synthesis run polls `/status` for minutes, so a
token minted at the start of a job survives it — but only by luck if the app has
been open for 55 minutes already. The right shape is a single "get me a valid
token" helper that refreshes when the token is within a few minutes of expiry
and is awaited before every request; `expo-auth-session`'s refresh grant returns
a fresh `id_token` alongside the access token. One place to get right, not one
per call.

One rough edge: the header handed to `expo-audio` is fixed when playback starts.
A token expiring mid-episode would only bite on a re-buffer or a seek. Episodes
are capped at 30 minutes, so a token that is fresh at play time cannot expire
before the end — refreshing before starting playback is enough.

## Effort

Half a day, most of it clicking in the console and waiting for a dev build.
The Expo side is a sign-in screen, a token store, and a fetch wrapper.

## The one thing I could not verify

I did not write the `programmaticClients` setting to the live project — that is
a configuration change to your deployment, and the handoff said no
implementation until you have picked. The documentation is explicit that the
allowlist coexists with the Google-managed client, and the empirical half (the
resource exists, is Google-managed, and the beta commands address it) checks
out. The remaining risk is that an org policy blocks creating OAuth clients in
this project, which shows up in the first minute of step 2 and, if it happens,
pushes you to the app-level-auth option above.

## Local development is untouched

The app keeps talking to the laptop over plain HTTP with the ATS exception. The
token logic keys off the base URL: no token against `http://…`, bearer against
the `run.app` URL.
