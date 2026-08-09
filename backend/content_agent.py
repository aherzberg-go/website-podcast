"""Step A: retrieve an article and rewrite it as spoken narration.

A single call to gemini-3.6-flash with the URL-context tool. Not a two-pass
extract-then-rewrite: two passes would be more faithful but cost twice as
much, and fidelity was sufficient on the articles tested. The character count
is logged so any drift toward summarising becomes visible instead of silent.
"""

import logging

from backend import config, errors

logger = logging.getLogger(__name__)

_INSTRUCTION = """You are a narration writer preparing web articles to be read aloud as a spoken
podcast segment, in {language}.

You will be given a URL. Use the URL context tool to retrieve the article's
content before writing anything.

Your task:

1. Rewrite the article's content as natural, flowing spoken narration in
   {language} — written to be read aloud, like a podcast narrator would
   deliver it.

2. Do NOT summarize or shorten the substantive content. Preserve all important
   facts, figures, direct quotes, names, numbers, and nuanced claims from the
   source. You may drop structural elements that don't translate to speech —
   tables, bullet lists, image captions, navigation text, ads, footnotes,
   cookie notices, related-article boilerplate — but if a table or list
   contains information necessary to understand the article, describe that
   information in flowing prose instead of dropping it.

3. Begin your output with the article's title on a line of its own, in this
   exact form:

   [[TITEL: the article's own title]]

   Use the title the article actually carries, translated into {language} only
   if the article's title is in another language. Do not invent a title, and do
   not write a subtitle or a summary here.

4. After the title, write a short two-to-three sentence spoken introduction in
   {language} that briefly states what the piece is about — like a podcast
   host's cold open — before continuing into the full narration.

5. Mark the article's natural section breaks. Before each new section of the
   narration, put a line of its own in this exact form:

   [[KAPITEL: a short label for what follows]]

   Rules for these markers:
   - Between three and eight of them for a typical article. Omit them entirely
     for a short piece that has no real sections.
   - The label is four to seven words, in {language}, describing what that
     section is about. It is not a sentence and takes no final full stop.
   - Put a blank line before and after the marker line.
   - Never place a marker inside a paragraph or in the middle of a line.
   - The introduction from point 4 comes before the first marker.
   - Write the keywords TITEL and KAPITEL exactly as spelled here, in every
     language. They are read by a program, not by a listener.

6. Write entirely in {language}, regardless of the source article's language.

7. Style: natural spoken language, varied sentence length, smooth transitions
   between topics/paragraphs, no headers, no bullet points, no markdown
   formatting, no parenthetical asides that don't work when spoken aloud.

8. Do not add your own commentary, opinions, or meta-remarks beyond what's
   needed for narration flow. Stay faithful to the source content.

9. Output ONLY the marker lines and the final {language} narration text. No
   preamble, no explanation, no markdown formatting, no quotation marks around
   the whole text."""


def system_instruction(language: str) -> str:
    """The content instruction for one output language."""
    return _INSTRUCTION.format(language=config.LANGUAGES[language]["name"])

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
    candidate = response.candidates[0]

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
    url: str, language: str = config.DEFAULT_LANGUAGE, client=None
) -> str:
    """Retrieve the article at `url` and return raw narration for `language`.

    The return value still contains the [[TITEL:]] and [[KAPITEL:]] markers —
    `narration.parse` removes them. Callers cache this raw text, so the parser
    can change later without paying for the article again.
    """
    client = client or config.genai_client()
    try:
        response = client.models.generate_content(
            model=config.TEXT_MODEL,
            contents=url,
            config={
                "system_instruction": system_instruction(language),
                "tools": [{"url_context": {}}],
                "max_output_tokens": config.MAX_OUTPUT_TOKENS,
            },
        )
    except Exception as exc:
        raise errors.wrap_google_error(exc, errors.RETRIEVAL_FAILED) from exc
    return extract_narration(response)
