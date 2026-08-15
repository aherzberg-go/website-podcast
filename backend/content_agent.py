"""Step A: retrieve an article and rewrite it as spoken narration.

A single call to gemini-3.6-flash with the URL-context tool. Not a two-pass
extract-then-rewrite: two passes would be more faithful but cost twice as
much, and fidelity was sufficient on the articles tested. The character count
is logged so any drift toward summarising becomes visible instead of silent.
"""

import logging

from backend import config, errors, personas

logger = logging.getLogger(__name__)


def system_instruction(language: str, persona: str = personas.DEFAULT) -> str:
    """The content instruction for one output language and one narration style."""
    return personas.instruction(persona).format(
        language=config.LANGUAGES[language]["name"]
    )


_SUCCESS = "URL_RETRIEVAL_STATUS_SUCCESS"


def _enum_name(value) -> str:
    """Read an enum's name whether the SDK hands back an enum or a string."""
    name = getattr(value, "name", None) or str(value)
    return name.rsplit(".", 1)[-1]


def extract_narration(response) -> str:
    """Validate the response and return the narration, or raise PipelineError.

    THE CRITICAL CHECK: whether retrieval succeeded is not detectable from the
    generated text. On failure the model may return fluent, entirely invented
    narration with fabricated names and quotes. Only the status field decides.
    """
    candidates = getattr(response, "candidates", None)
    if not candidates:
        # A blocked prompt comes back with no candidate at all. Without this it
        # would escape as a TypeError and be reported as a synthesis failure,
        # whose "try again" repeats the identical fetch.
        logger.warning("The model returned no candidate")
        raise errors.PipelineError(errors.RETRIEVAL_FAILED)

    candidate = candidates[0]

    metadata = getattr(candidate, "url_context_metadata", None)
    entries = getattr(metadata, "url_metadata", None) if metadata else None
    if not entries:
        logger.warning("No url_context_metadata — the URL tool was never used")
        raise errors.PipelineError(errors.RETRIEVAL_FAILED)

    statuses = [_enum_name(entry.url_retrieval_status) for entry in entries]
    if any(status != _SUCCESS for status in statuses):
        logger.warning("URL retrieval failed: %s", statuses)
        raise errors.PipelineError(errors.RETRIEVAL_FAILED)

    finish_reason = _enum_name(candidate.finish_reason)
    if finish_reason != "STOP":
        # MAX_TOKENS means the text ends mid-sentence.
        logger.warning("Generation did not finish cleanly: %s", finish_reason)
        raise errors.PipelineError(errors.RETRIEVAL_FAILED)

    text = (response.text or "").strip()
    if not text:
        logger.warning("Retrieval reported success but the response was empty")
        raise errors.PipelineError(errors.RETRIEVAL_FAILED)

    logger.info("Narration generated: %d characters", len(text))
    return text


def fetch_narration(
    url: str,
    language: str = config.DEFAULT_LANGUAGE,
    persona: str = personas.DEFAULT,
    client=None,
) -> str:
    """Retrieve the article at `url` and return raw narration for `language`.

    The return value still contains the [[TITEL:]] and [[KAPITEL:]] markers —
    `narration.parse` removes them. Callers cache this raw text, so the parser
    can change later without paying for the article again.

    `persona` decides which instruction the model is given; it changes nothing
    about the call itself. A short persona simply comes back shorter, and every
    measurement downstream is taken from the text that actually arrives.
    """
    client = client or config.genai_client()
    try:
        response = client.models.generate_content(
            model=config.TEXT_MODEL,
            contents=url,
            config={
                "system_instruction": system_instruction(language, persona),
                "tools": [{"url_context": {}}],
                "max_output_tokens": config.MAX_OUTPUT_TOKENS,
            },
        )
    except Exception as exc:
        raise errors.wrap_google_error(exc, errors.RETRIEVAL_FAILED) from exc
    return extract_narration(response)
