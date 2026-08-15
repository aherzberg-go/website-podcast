from backend import audio, narration

FULL = """[[TITEL: Exploring Generative AI]]

Willkommen zu dieser Folge. Heute geht es um Werkzeuge.

[[KAPITEL: Warum überhaupt testen]]

Der erste Punkt betrifft die Auswahl.

Noch ein Absatz dazu.

[[KAPITEL: Was davon bleibt]]

Zum Schluss bleibt die Frage offen."""


def chapters(result):
    return [s.chapter for s in result.sections if s.chapter]


def test_the_title_is_lifted_out_of_the_text():
    result = narration.parse(FULL)
    assert result.title == "Exploring Generative AI"
    assert "Exploring Generative AI" not in result.text


def test_the_chapters_are_found_in_order():
    assert chapters(narration.parse(FULL)) == [
        "Warum überhaupt testen",
        "Was davon bleibt",
    ]


def test_the_cold_open_is_its_own_section_with_no_chapter():
    sections = narration.parse(FULL).sections
    assert sections[0].chapter == ""
    assert sections[0].text.startswith("Willkommen")


def test_no_marker_survives_into_the_spoken_text():
    # If one did, the listener would hear the brackets read aloud.
    assert "[[" not in narration.parse(FULL).text
    assert "]]" not in narration.parse(FULL).text


def test_the_spoken_text_is_exactly_the_sections_joined():
    result = narration.parse(FULL)
    assert result.text == "\n\n".join(s.text for s in result.sections if s.text)


def test_a_narration_with_no_markers_is_returned_unchanged():
    raw = "Nur ein Absatz.\n\nUnd noch einer."
    result = narration.parse(raw)
    assert result.text == raw
    assert result.title == ""
    assert chapters(result) == []


def test_a_title_without_chapters_works():
    result = narration.parse("[[TITEL: Nur ein Titel]]\n\nDer Text.")
    assert result.title == "Nur ein Titel"
    assert result.text == "Der Text."
    assert chapters(result) == []


def test_a_chapter_at_the_very_start_needs_no_cold_open():
    result = narration.parse("[[KAPITEL: Sofort]]\n\nText.")
    assert chapters(result) == ["Sofort"]
    assert result.sections[0].chapter == "Sofort"


def test_english_keywords_and_any_case_are_accepted():
    # A model writing English prose will sometimes translate the keyword.
    result = narration.parse("[[title: Mixed]]\n\nA.\n\n[[Chapter: Two]]\n\nB.")
    assert result.title == "Mixed"
    assert chapters(result) == ["Two"]


def test_sloppy_spacing_inside_a_marker_is_tolerated():
    assert narration.parse("[[  TITEL :  Getrimmt  ]]\n\nText.").title == "Getrimmt"


def test_a_malformed_marker_is_removed_rather_than_spoken():
    result = narration.parse("[[KAPITE: kaputt]]\n\nText.\n\n[[ nonsense ]]\n\nMehr.")
    assert "[[" not in result.text
    assert result.text == "Text.\n\nMehr."
    assert chapters(result) == []


def test_a_bracket_with_no_closing_pair_is_removed_rather_than_spoken():
    # _RESIDUAL only matches balanced [[...]]. Half a marker would otherwise
    # reach the speech API and be read out.
    for raw in ("Er sagte [[ etwas Wichtiges.", "Er sagte ]] etwas Wichtiges."):
        result = narration.parse(raw)
        assert "[[" not in result.text and "]]" not in result.text, raw
        assert result.text == "Er sagte etwas Wichtiges.", raw


def test_windows_line_endings_do_not_hide_the_markers():
    # The marker pattern anchors to the end of a line, so a stray \r would stop
    # every title and chapter matching — and _RESIDUAL would still strip the
    # brackets, so the only symptom would be an episode with no chapters that
    # looks like the model ignored the instruction.
    result = narration.parse(
        "[[TITEL: Mit CRLF]]\r\n\r\nKalt.\r\n\r\n[[KAPITEL: Eins]]\r\n\r\nA."
    )
    assert result.title == "Mit CRLF"
    assert chapters(result) == ["Eins"]
    assert result.text == "Kalt.\n\nA."
    assert "\r" not in result.text


def test_a_bracket_in_the_middle_of_a_sentence_leaves_no_double_space():
    result = narration.parse("Er sagte [[KAPITEL: nein]] mitten im Satz.")
    assert result.text == "Er sagte mitten im Satz."
    assert chapters(result) == []


def test_a_mistyped_marker_costs_its_own_line_and_not_the_paragraphs_after_it():
    # One bracket short, and a later `]]` anywhere in the same section: a strip
    # that reaches from the first to the second takes every paragraph in
    # between out of the episode, and nothing downstream notices — the word
    # count is measured after the cut, and the narration is cached and stored
    # as if the model had written it that way.
    result = narration.parse(
        "[[TITEL: T]]\n\nIntro.\n\n[[KAPITEL: Hintergrund]\n\n"
        "Erster Absatz.\n\nZweiter Absatz.\n\n[[Anmerkung]]\n\nSchluss."
    )
    assert "Erster Absatz." in result.text
    assert "Zweiter Absatz." in result.text
    assert "Schluss." in result.text


def test_a_bracket_inside_a_title_marker_is_not_read_aloud():
    # parse leaves the title marker in the body on purpose, so _tidy is the only
    # thing standing between a bracketed label and the speech API.
    result = narration.parse("[[TITEL: Die Studie [2024] im Detail]]\n\nKalt.")
    assert result.title == "Die Studie [2024] im Detail"
    assert result.text == "Kalt."


def test_two_markers_on_one_line_keep_the_prose_between_them():
    result = narration.parse("[[TITEL: A]] echte Prosa [[KAPITEL: B]]\n\nText.")
    assert "echte Prosa" in result.text
    assert "[" not in result.text and "]" not in result.text


def test_a_trailing_marker_does_not_become_an_empty_chapter():
    result = narration.parse("Text.\n\n[[KAPITEL: Leer am Ende]]")
    assert chapters(result) == []
    assert result.text == "Text."


def test_two_markers_in_a_row_yield_one_chapter_not_two():
    # Two chapters starting at the same point would share a timestamp.
    result = narration.parse("A.\n\n[[KAPITEL: Eins]]\n\n[[KAPITEL: Zwei]]\n\nB.")
    assert chapters(result) == ["Zwei"]


def test_a_second_title_marker_is_ignored():
    result = narration.parse("[[TITEL: Erster]]\n\n[[TITEL: Zweiter]]\n\nText.")
    assert result.title == "Erster"


def test_empty_input_is_empty_output():
    result = narration.parse("")
    assert result.text == ""
    assert result.title == ""
    assert result.sections == []


def test_a_narration_without_chapters_chunks_exactly_as_before():
    text = "Ein Absatz.\n\nEin zweiter Absatz."
    result = narration.parse(text)
    chunks, starts = narration.chunk_by_chapter(result)
    assert chunks == audio.chunk_text(text)
    assert starts == []


def test_no_chunk_spans_two_chapters():
    result = narration.parse(
        "Kalt.\n\n[[KAPITEL: Eins]]\n\nA.\n\n[[KAPITEL: Zwei]]\n\nB."
    )
    chunks, _ = narration.chunk_by_chapter(result)
    # Every chapter's text is short, so each section is one chunk and no chunk
    # may contain text from two of them.
    assert chunks == ["Kalt.", "A.", "B."]


def test_each_chapter_reports_the_chunk_it_begins_at():
    result = narration.parse(
        "Kalt.\n\n[[KAPITEL: Eins]]\n\nA.\n\n[[KAPITEL: Zwei]]\n\nB."
    )
    _, starts = narration.chunk_by_chapter(result)
    # Title and index come back paired, so nothing downstream has to re-derive
    # which sections were chapters and line the two lists up by position.
    assert starts == [("Eins", 1), ("Zwei", 2)]


def test_a_chapter_longer_than_one_chunk_still_starts_on_a_boundary():
    long_body = "\n\n".join(["Satz " * 40] * 6)   # several chunks' worth
    result = narration.parse(
        f"Kalt.\n\n[[KAPITEL: Lang]]\n\n{long_body}\n\n[[KAPITEL: Kurz]]\n\nEnde."
    )
    chunks, starts = narration.chunk_by_chapter(result, max_bytes=300)
    indices = [index for _, index in starts]
    assert len(chunks) > 3
    assert indices[0] == 1                       # right after the cold open
    assert indices[1] == len(chunks) - 1         # the last chunk is the last chapter
    assert len(set(indices)) == len(indices)     # no two chapters share a chunk


def test_a_chapter_first_narration_starts_at_chunk_zero():
    result = narration.parse("[[KAPITEL: Sofort]]\n\nText.")
    _, starts = narration.chunk_by_chapter(result)
    assert starts == [("Sofort", 0)]


def test_the_chunks_reassemble_into_the_spoken_text():
    result = narration.parse(
        "Kalt.\n\n[[KAPITEL: Eins]]\n\nA.\n\n[[KAPITEL: Zwei]]\n\nB."
    )
    chunks, _ = narration.chunk_by_chapter(result)
    assert "\n\n".join(chunks) == result.text


def test_every_chunk_respects_the_byte_limit():
    long_body = "\n\n".join(["Satz " * 40] * 6)
    result = narration.parse(f"[[KAPITEL: Lang]]\n\n{long_body}")
    chunks, _ = narration.chunk_by_chapter(result, max_bytes=300)
    assert all(len(c.encode("utf-8")) <= 300 for c in chunks)


def test_timestamps_are_exact_prefix_sums_of_chunk_durations():
    result = narration.parse("Kalt.\n\n[[KAPITEL: Eins]]\n\nA.\n\n[[KAPITEL: Zwei]]\n\nB.")
    chunks, starts = narration.chunk_by_chapter(result)
    seconds = [1.5, 2.25, 3.0][: len(chunks)]
    assert [sum(seconds[:i]) for _, i in starts] == [1.5, 3.75]
