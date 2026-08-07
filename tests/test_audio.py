import io
import wave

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


def make_wav(seconds: float, sample_rate: int = 24000, value: int = 0) -> bytes:
    frames = int(seconds * sample_rate)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(sample_rate)
        writer.writeframes(value.to_bytes(2, "little", signed=True) * frames)
    return buffer.getvalue()


def read_wav(blob: bytes):
    with wave.open(io.BytesIO(blob), "rb") as reader:
        return reader.getparams(), reader.readframes(reader.getnframes())


def test_concatenated_duration_is_the_sum_of_the_parts():
    combined = audio.concat_wav([make_wav(1.0), make_wav(0.5), make_wav(0.25)])
    params, _ = read_wav(combined)
    assert params.nframes == 24000 + 12000 + 6000


def test_format_is_preserved():
    combined = audio.concat_wav([make_wav(0.1), make_wav(0.1)])
    params, _ = read_wav(combined)
    assert params.nchannels == 1
    assert params.sampwidth == 2
    assert params.framerate == 24000


def test_audio_content_is_kept_in_the_order_given():
    combined = audio.concat_wav([make_wav(0.01, value=1), make_wav(0.01, value=2)])
    _, frames = read_wav(combined)
    half = len(frames) // 2
    assert set(frames[:half]) == {1, 0}
    assert set(frames[half:]) == {2, 0}


def test_headerless_raw_pcm_is_accepted():
    raw = (7).to_bytes(2, "little", signed=True) * 100
    combined = audio.concat_wav([make_wav(0.01), raw])
    params, _ = read_wav(combined)
    assert params.nframes == 240 + 100


def test_single_blob_round_trips():
    original = make_wav(0.3)
    params, frames = read_wav(audio.concat_wav([original]))
    assert params.nframes == 7200
    assert len(frames) == 14400
