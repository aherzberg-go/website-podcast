import types

import pytest

from backend import config, content_agent, errors


def fake_response(
    text="Willkommen zu dieser Folge.",
    retrieval_status="URL_RETRIEVAL_STATUS_SUCCESS",
    finish_reason="STOP",
    with_metadata=True,
):
    """Mimic the nested shape of a google-genai response."""
    url_metadata = types.SimpleNamespace(
        url_retrieval_status=types.SimpleNamespace(name=retrieval_status)
    )
    candidate = types.SimpleNamespace(
        finish_reason=types.SimpleNamespace(name=finish_reason),
        url_context_metadata=(
            types.SimpleNamespace(url_metadata=[url_metadata]) if with_metadata else None
        ),
    )
    return types.SimpleNamespace(candidates=[candidate], text=text)


def test_successful_retrieval_returns_the_narration():
    assert (
        content_agent.extract_narration(fake_response()) == "Willkommen zu dieser Folge."
    )


def test_failed_retrieval_aborts_even_though_the_text_looks_perfect():
    # The exact failure mode this system exists to prevent: fluent invented
    # narration that reads as a real article.
    response = fake_response(
        text="Der Bericht von Dr. Anna Weber zeigt einen Anstieg um 42 Prozent.",
        retrieval_status="URL_RETRIEVAL_STATUS_ERROR",
    )
    with pytest.raises(errors.PipelineError) as excinfo:
        content_agent.extract_narration(response)
    assert str(excinfo.value) == errors.RETRIEVAL_FAILED


def test_paywalled_url_aborts():
    response = fake_response(retrieval_status="URL_RETRIEVAL_STATUS_PAYWALL")
    with pytest.raises(errors.PipelineError):
        content_agent.extract_narration(response)


def test_missing_metadata_aborts_because_the_tool_was_never_used():
    with pytest.raises(errors.PipelineError):
        content_agent.extract_narration(fake_response(with_metadata=False))


def test_truncated_output_aborts():
    response = fake_response(finish_reason="MAX_TOKENS")
    with pytest.raises(errors.PipelineError):
        content_agent.extract_narration(response)


def test_empty_text_aborts():
    with pytest.raises(errors.PipelineError):
        content_agent.extract_narration(fake_response(text="  "))


def test_plain_string_enum_values_are_handled():
    response = fake_response()
    response.candidates[0].finish_reason = "FinishReason.STOP"
    response.candidates[0].url_context_metadata.url_metadata[0].url_retrieval_status = (
        "UrlRetrievalStatus.URL_RETRIEVAL_STATUS_SUCCESS"
    )
    assert (
        content_agent.extract_narration(response) == "Willkommen zu dieser Folge."
    )


def test_fetch_narration_passes_the_url_and_enables_the_url_tool():
    captured = {}

    class FakeModels:
        def generate_content(self, **kwargs):
            captured.update(kwargs)
            return fake_response()

    client = types.SimpleNamespace(models=FakeModels())
    result = content_agent.fetch_narration("https://example.com/article", client=client)

    assert result == "Willkommen zu dieser Folge."
    assert captured["contents"] == "https://example.com/article"
    assert captured["config"]["tools"] == [{"url_context": {}}]
    assert captured["config"]["max_output_tokens"] == 30000
    assert "German" in captured["config"]["system_instruction"]


def test_expired_credentials_produce_the_actionable_message():
    class FailingModels:
        def generate_content(self, **kwargs):
            raise RuntimeError("401 UNAUTHENTICATED: Reauthentication is needed")

    client = types.SimpleNamespace(models=FailingModels())
    with pytest.raises(errors.PipelineError) as excinfo:
        content_agent.fetch_narration("https://example.com/a", client=client)
    assert str(excinfo.value) == errors.AUTH_EXPIRED


def test_the_instruction_still_forbids_summarising():
    # The project's recorded decision is fidelity over brevity. The opposite
    # experiment lives on the branch prompt/professor-persona-shortening.
    assert "Do NOT summarize" in content_agent.system_instruction("de")


@pytest.mark.parametrize(
    "language,name", [("de", "German"), ("en", "English"), ("fr", "French")]
)
def test_the_instruction_names_the_requested_language(language, name):
    instruction = content_agent.system_instruction(language)
    assert name in instruction
    # ...and does not name a different one, which would be an invitation to
    # write in the wrong language.
    others = {"German", "English", "French"} - {name}
    assert not (others & set(instruction.split()))


def test_the_instruction_asks_for_both_marker_kinds():
    instruction = content_agent.system_instruction("de")
    assert "[[TITEL:" in instruction
    assert "[[KAPITEL:" in instruction


def test_the_marker_keywords_stay_german_in_every_language():
    # One parser serves all three languages, so the keyword must not be
    # translated even when the narration is English.
    for language in config.LANGUAGES:
        assert "[[TITEL:" in content_agent.system_instruction(language)


def test_an_unknown_language_is_refused():
    with pytest.raises(KeyError):
        content_agent.system_instruction("zz")


def test_fetch_narration_passes_the_language_specific_instruction():
    seen = {}

    class FakeModels:
        def generate_content(self, **kwargs):
            seen.update(kwargs)
            raise RuntimeError("stop here — we only wanted the request")

    client = types.SimpleNamespace(models=FakeModels())
    with pytest.raises(errors.PipelineError):
        content_agent.fetch_narration("https://example.com/a", "fr", client=client)
    assert "French" in seen["config"]["system_instruction"]
