import pytest

from backend import audio


def encoded_size(text: str) -> int:
    return len(text.encode("utf-8"))


def test_short_text_stays_one_chunk():
    assert audio.chunk_text("Ein kurzer Satz.") == ["Ein kurzer Satz."]


def test_empty_text_produces_no_chunks():
    assert audio.chunk_text("   \n\n  ") == []


def test_paragraphs_are_packed_up_to_the_limit():
    paragraph = "Wort " * 20  # ~100 bytes
    text = "\n\n".join([paragraph.strip()] * 10)
    chunks = audio.chunk_text(text, max_bytes=300)
    assert len(chunks) > 1
    assert all(encoded_size(c) <= 300 for c in chunks)


def test_limit_is_measured_in_bytes_not_characters():
    # 100 umlauts = 100 characters but 200 bytes.
    text = "ä" * 100
    chunks = audio.chunk_text(text, max_bytes=150)
    assert len(chunks) == 2
    assert all(encoded_size(c) <= 150 for c in chunks)


def test_oversized_paragraph_is_split_at_sentence_boundaries():
    sentence = "Dies ist ein vollständiger Satz mit Inhalt. "
    text = sentence * 30
    chunks = audio.chunk_text(text, max_bytes=200)
    assert all(encoded_size(c) <= 200 for c in chunks)
    # Every chunk ends on a sentence terminator, never mid-sentence.
    assert all(c.rstrip().endswith(".") for c in chunks)


def test_no_words_are_lost_or_reordered():
    text = "\n\n".join(f"Absatz Nummer {i} mit etwas Text darin." for i in range(50))
    chunks = audio.chunk_text(text, max_bytes=120)
    assert " ".join(chunks).split() == text.split()


def test_a_single_word_longer_than_the_limit_is_hard_sliced():
    text = "A" * 500
    chunks = audio.chunk_text(text, max_bytes=100)
    assert all(encoded_size(c) <= 100 for c in chunks)
    assert "".join(chunks) == text


def test_realistic_german_article_never_exceeds_the_api_limit():
    paragraph = (
        "Die Studie untersucht, wie sich die Größe der Stichprobe auf die "
        "Aussagekraft auswirkt. Über 3.000 Teilnehmerinnen und Teilnehmer "
        "wurden befragt. Die Ergebnisse überraschten die Fachwelt. "
    )
    text = "\n\n".join([paragraph.strip()] * 40)
    chunks = audio.chunk_text(text)
    assert all(encoded_size(c) <= 3800 for c in chunks)
    assert len(chunks) >= 2
