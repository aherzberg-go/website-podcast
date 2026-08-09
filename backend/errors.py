"""Error taxonomy. Every message here is shown to the user verbatim."""

RETRIEVAL_FAILED = "Could not retrieve content from this URL."
AUTH_EXPIRED = (
    "Google credentials expired. "
    "Please run: gcloud auth application-default login"
)
# Deployed, the container uses a service account that does not expire, so
# "credentials expired" is never the right diagnosis and the gcloud command it
# suggests cannot even be run there. A 403 means a role is missing or an API is
# not enabled.
NOT_PERMITTED = (
    "The server is not allowed to call this Google API. "
    "Check the service account's roles and that the API is enabled."
)
SYNTHESIS_FAILED = "Speech synthesis failed. Please try again."
FFMPEG_MISSING = "ffmpeg is not installed. Please run: brew install ffmpeg"
TOO_LONG = "This article is too long to synthesize. Try a shorter one."

# Substrings that identify an expired Application Default Credentials session.
# The raw failure is an opaque HTTP 401, so we match on what the SDKs actually
# put in the message.
_AUTH_MARKERS = (
    "401",
    "UNAUTHENTICATED",
    "RefreshError",
    "invalid_grant",
    "Reauthentication",
    "invalid_rapt",
    "credentials",
)


class PipelineError(Exception):
    """A failure whose message is meant for the end user, not a stack trace."""


class TransientError(Exception):
    """A failure worth waiting out: a rate limit or a server-side blip.

    Distinct from PipelineError because the response is different — back off
    and try again, rather than tell the user and stop.
    """


def wrap_google_error(exc: Exception, fallback: str) -> PipelineError:
    """Translate an exception from a Google API into a user-facing error.

    Expired credentials get their own message because the raw error is an
    opaque 401 and the fix is a specific command.
    """
    if isinstance(exc, PipelineError):
        return exc
    text = f"{type(exc).__name__}: {exc}"
    if any(marker in text for marker in _AUTH_MARKERS):
        return PipelineError(AUTH_EXPIRED)
    return PipelineError(fallback)
