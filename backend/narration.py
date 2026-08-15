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
# One line, and the shortest match on it. A marker the model mistyped
# (`[[KAPITEL: …]`, one bracket short) must not reach forward to the next `]]`
# and take every paragraph in between with it — the narration would be shorter
# by whole sections, and nothing downstream would notice. Lazy rather than
# greedy so that two markers on one line do not swallow the prose between them;
# a bracket inside a marker (`[[TITEL: Die Studie [2024]]]`) still comes out,
# which the title marker needs — parse leaves it in the body for _tidy.
_RESIDUAL = re.compile(r"\[\[[^\n]*?\]\]")
# What _RESIDUAL leaves behind: a `[[` with no closing `]]`, the other way
# round, or the single bracket a mistyped marker ends on. Removing the
# delimiters and keeping the prose is the right trade — the alternative is the
# speech API reading the brackets out.
_STRAY = re.compile(r"[\[\]]")
_RUNS = re.compile(r"[ \t]{2,}")
_BLANKS = re.compile(r"\n{3,}")
_LINE_ENDINGS = re.compile(r"\r\n?")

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
    body = _RESIDUAL.sub("", body)   # never speak a marker...
    body = _STRAY.sub("", body)      # ...nor half of one
    body = _RUNS.sub(" ", body)      # ...nor the gap removing it left behind
    return _BLANKS.sub("\n\n", body).strip()


def parse(raw: str) -> Narration:
    """Split raw model output into a title, sections, and speakable text."""
    # Line endings first, and once: _MARKER anchors each marker to the end of
    # its line, so a single stray \r would stop every title and chapter being
    # recognised — silently, because the brackets would still be stripped from
    # the text. The symptom would be an episode that looks like the model
    # ignored the instruction.
    raw = _LINE_ENDINGS.sub("\n", raw)

    title = ""
    sections: list[Section] = []
    pending, cursor = "", 0

    for match in _MARKER.finditer(raw):
        label = match.group(2).strip()
        if match.group(1).upper() in _TITLE_KEYWORDS:
            # A title is not a section break, so the cursor stays put and the
            # marker simply falls inside whichever section it sits in — _tidy
            # strips it there, along with every other bracket. A second title
            # marker is noise.
            title = title or label
            continue
        sections.append(Section(pending, _tidy(raw[cursor : match.start()])))
        pending, cursor = label, match.end()

    sections.append(Section(pending, _tidy(raw[cursor:])))

    # A chapter with nothing under it is not a chapter.
    sections = [section for section in sections if section.text]

    return Narration(
        text="\n\n".join(section.text for section in sections),
        title=title,
        sections=sections,
    )


def chunk_by_chapter(
    result: Narration, max_bytes: int = config.MAX_CHUNK_BYTES
) -> tuple[list[str], list[tuple[str, int]]]:
    """Chunk the narration, and report where each chapter begins.

    Returns the chunks, and for each chapter its title paired with the INDEX of
    the chunk it starts at. Paired here rather than handed back as bare indices
    for the caller to re-match, because this is the one place both are in hand:
    matching them up afterwards would mean stating "a section with a chapter
    starts one" twice and joining the two lists by position.

    Sections are chunked separately so that no chunk ever spans a chapter
    boundary — which is what makes a chapter's timestamp the exact sum of the
    measured durations of the chunks before it, rather than an estimate.
    """
    chunks: list[str] = []
    starts: list[tuple[str, int]] = []
    for section in result.sections:
        if section.chapter:
            starts.append((section.chapter, len(chunks)))
        chunks.extend(audio.chunk_text(section.text, max_bytes))
    return chunks, starts
