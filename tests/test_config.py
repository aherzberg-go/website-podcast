import pytest

from backend import config, errors


def test_voices_are_exactly_the_two_allowed():
    assert config.VOICES == ("Iapetus", "Umbriel")
    assert config.DEFAULT_VOICE in config.VOICES


def test_chunk_limit_leaves_margin_below_the_hard_api_limit():
    assert config.MAX_CHUNK_BYTES == 3800
    assert config.MAX_CHUNK_BYTES < 4000


def test_tts_endpoint_is_cloud_text_to_speech_not_vertex():
    assert config.TTS_ENDPOINT == (
        "https://texttospeech.googleapis.com/v1beta1/text:synthesize"
    )


def test_pipeline_error_carries_a_user_facing_message():
    err = errors.PipelineError(errors.RETRIEVAL_FAILED)
    assert str(err) == "Could not retrieve content from this URL."


def test_auth_message_names_the_exact_command_to_run():
    assert "gcloud auth application-default login" in errors.AUTH_EXPIRED


def test_wrap_google_error_recognises_expired_credentials():
    wrapped = errors.wrap_google_error(
        RuntimeError("401 UNAUTHENTICATED: Request had invalid credentials"),
        errors.RETRIEVAL_FAILED,
    )
    assert str(wrapped) == errors.AUTH_EXPIRED


def test_wrap_google_error_falls_back_for_other_failures():
    wrapped = errors.wrap_google_error(
        RuntimeError("connection reset"), errors.SYNTHESIS_FAILED
    )
    assert str(wrapped) == errors.SYNTHESIS_FAILED


def test_wrap_google_error_passes_pipeline_errors_through_unchanged():
    original = errors.PipelineError(errors.RETRIEVAL_FAILED)
    assert errors.wrap_google_error(original, errors.SYNTHESIS_FAILED) is original
