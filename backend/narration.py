"""Lifting the model's markers out of the narration it writes.

The content model is asked to mark the article's title and its section breaks
inline, with `[[TITEL: …]]` and `[[KAPITEL: …]]` on their own lines. Inline
markers rather than a structured response, because a forced JSON schema does not
combine reliably with the URL-context tool, and switching would mean rewriting
the retrieval check that stops a failed fetch becoming an invented article.

Two rules make the rest of the pipeline simple:

  * Nothing bracket-shaped survives into `Narration.text`. A marker that reached
    the speech API would be read aloud.
  * A chapter with no text under it is not a chapter, so two adjacent markers
    cannot produce two chapters that share a timestamp.

Pure functions: no I/O, no network, no clock.
"""

import re
from dataclasses import dataclass, field

from backend import audio, config

# On its own line only. A bracket in the middle of a sentence is prose the model
# wrote, not a marker — it is stripped, but it starts nothing.
_MARKER = re.compile(
    r"^[ \t]*\[\[[ \t]*(TITEL|TITLE|KAPITEL|CHAPTER)[ \t]*:[ \t]*(.+?)[ \t]*\]\][ \t]*$",
    re.MULTILINE | re.IGNORECASE,
)
_RESIDUAL = re.compile(r"\[\[.*?\]\]", re.DOTALL)
_RUNS = re.compile(r"[ \t]{2,}")
_BLANKS = re.compile(r"\n{3,}")

_TITLE_KEYWORDS = ("TITEL", "TITLE")


@dataclass
class Section:
    """One stretch of narration. `chapter` is the chapter it begins, or ""."""

    chapter: str
    text: str


@dataclass
class Narration:
    text: str
    title: str = ""
    sections: list[Section] = field(default_factory=list)


def _tidy(body: str) -> str:
    body = _RESIDUAL.sub("", body)   # never speak a stray bracket
    body = _RUNS.sub(" ", body)      # ...nor the gap removing it left behind
    return _BLANKS.sub("\n\n", body).strip()


def parse(raw: str) -> Narration:
    """Split raw model output into a title, sections, and speakable text."""
    title = ""
    sections: list[Section] = []
    pending, buffer, cursor = "", [], 0

    for match in _MARKER.finditer(raw):
        buffer.append(raw[cursor : match.start()])
        cursor = match.end()
        keyword = match.group(1).upper()
        label = match.group(2).strip()
        if keyword in _TITLE_KEYWORDS:
            if not title:            # a second title marker is noise
                title = label
            continue
        sections.append(Section(pending, _tidy("".join(buffer))))
        pending, buffer = label, []

    buffer.append(raw[cursor:])
    sections.append(Section(pending, _tidy("".join(buffer))))

    # A chapter with nothing under it is not a chapter.
    sections = [section for section in sections if section.text]

    return Narration(
        text="\n\n".join(section.text for section in sections),
        title=title,
        sections=sections,
    )


def chunk_by_chapter(
    result: Narration, max_bytes: int = config.MAX_CHUNK_BYTES
) -> tuple[list[str], list[int]]:
    """Chunk the narration, and report where each chapter begins.

    Returns the chunks, and for each chapter the INDEX of the chunk it starts
    at. Sections are chunked separately so that no chunk ever spans a chapter
    boundary — which is what makes a chapter's timestamp the exact sum of the
    measured durations of the chunks before it, rather than an estimate.
    """
    chunks: list[str] = []
    starts: list[int] = []
    for section in result.sections:
        if section.chapter:
            starts.append(len(chunks))
        chunks.extend(audio.chunk_text(section.text, max_bytes))
    return chunks, starts
