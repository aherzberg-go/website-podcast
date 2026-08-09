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


def test_a_bracket_in_the_middle_of_a_sentence_leaves_no_double_space():
    result = narration.parse("Er sagte [[KAPITEL: nein]] mitten im Satz.")
    assert result.text == "Er sagte mitten im Satz."
    assert chapters(result) == []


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
