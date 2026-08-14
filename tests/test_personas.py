import pytest

from backend import content_agent, personas


def test_the_default_persona_is_one_of_the_registered_ones():
    assert personas.DEFAULT in personas.PERSONAS


def test_every_persona_carries_a_label_and_an_instruction():
    for key, spec in personas.PERSONAS.items():
        assert spec["label"], key
        assert spec["instruction"], key
        assert "{language}" in spec["instruction"], key


def test_every_persona_asks_for_the_title_marker():
    # The pipeline lifts the title out of the prose. A persona that forgot to
    # ask for it would file every episode under a URL slug.
    for key, spec in personas.PERSONAS.items():
        assert "[[TITEL:" in spec["instruction"], key


def test_an_unknown_persona_is_refused_rather_than_silently_defaulted():
    with pytest.raises(KeyError):
        personas.instruction("professor")


def test_the_default_persona_contributes_nothing_to_a_key():
    # Every episode on disk was made with it. A key that grew a suffix would
    # re-buy each of them the next time its URL came round.
    assert personas.key_part(personas.DEFAULT) == ""


def test_the_full_persona_cuts_the_academic_apparatus():
    text = personas.instruction("voll").lower()
    assert "appendix" in text
    assert "bibliography" in text or "references" in text


def test_the_full_persona_says_what_to_do_with_figure_references():
    assert "figure" in personas.instruction("voll").lower()


def test_the_full_persona_forbids_speaking_inline_citations():
    assert "citation" in personas.instruction("voll").lower()


def test_the_full_persona_does_not_demand_every_name_be_read_out():
    # Ten author names in a row is what the unsoftened rule produced.
    assert "author names" in personas.instruction("voll")


def test_the_instruction_names_the_output_language():
    filled = content_agent.system_instruction("fr", "voll")
    assert "French" in filled
    assert "{language}" not in filled


def test_the_old_module_level_instruction_is_gone():
    # Two copies of a prompt is how one of them quietly stops being used.
    assert not hasattr(content_agent, "_INSTRUCTION")


def test_all_three_personas_are_offered():
    assert set(personas.PERSONAS) == {"voll", "kurz", "begeistert"}


def test_the_short_persona_forbids_chapter_markers():
    # narration.chunk_by_chapter copes with a text that has none, but a model
    # told to produce three to eight of them for 300 words invents boundaries
    # that are not there.
    assert "[[KAPITEL:" in personas.instruction("kurz")
    assert "Do NOT emit" in personas.instruction("kurz")


def test_the_short_persona_states_a_word_budget():
    assert "150" in personas.instruction("kurz")
    assert "400" in personas.instruction("kurz")


def test_the_short_persona_contributes_to_the_key():
    # Otherwise the short version of an article would collide with the long one
    # and be served in its place forever.
    assert personas.key_part("kurz") == "|kurz"


def test_no_short_persona_asks_for_chapter_markers():
    for key in ("kurz", "begeistert"):
        assert "Do NOT emit" in personas.instruction(key), key


def test_only_the_enthusiastic_persona_allows_a_first_person_reaction():
    # It is the whole point of that style, and the thing the other two forbid.
    assert "first person" in personas.instruction("begeistert")
    assert "first person" not in personas.instruction("kurz")
    assert "first person" not in personas.instruction("voll")


def test_the_enthusiastic_persona_still_forbids_inventing_anything():
    # Enthusiasm is the one liberty taken. Facts stay the article's.
    assert "has to come from the article" in personas.instruction("begeistert")
