import types

import pytest

from backend import content_agent, errors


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


def test_system_instruction_forbids_summarising():
    assert "Do NOT summarize" in content_agent.SYSTEM_INSTRUCTION
