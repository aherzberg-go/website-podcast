import pytest

from backend import config, errors


def test_voices_are_exactly_the_two_allowed():
    assert config.VOICES == ("Iapetus", "Umbriel")
    assert config.DEFAULT_VOICE in config.VOICES


def test_three_languages_are_offered():
    assert set(config.LANGUAGES) == {"de", "en", "fr"}


def test_the_default_language_is_one_of_them():
    assert config.DEFAULT_LANGUAGE in config.LANGUAGES


def test_every_language_carries_everything_that_depends_on_it():
    for code, spec in config.LANGUAGES.items():
        assert spec["name"], code            # the name used in the prompt
        assert spec["code"], code            # BCP-47, for the speech API
        assert spec["style"], code           # the spoken-style instruction
        assert spec["code"].startswith(code), code


def test_the_old_split_constants_are_gone():
    # They are what let the narration language and the speech language
    # disagree. Nothing may read them again.
    assert not hasattr(config, "LANGUAGE_CODE")
    assert not hasattr(config, "STYLE_PROMPT")


def test_chunk_limit_leaves_margin_below_the_hard_api_limit():
    assert config.MAX_CHUNK_BYTES == 3800
    assert config.MAX_CHUNK_BYTES < 4000


def test_tts_endpoint_is_cloud_text_to_speech_not_vertex():
    assert config.TTS_ENDPOINT == (
        "https://texttospeech.googleapis.com/v1beta1/text:synthesize"
    )


def test_deployed_without_a_bucket_the_app_refuses_to_start(monkeypatch):
    # Silently storing episodes on the container's in-memory filesystem is the
    # exact bug the bucket exists to fix, and it fails invisibly. Reimported
    # because the check runs once, at import.
    import importlib

    monkeypatch.setenv("K_SERVICE", "url-zu-podcast")
    monkeypatch.delenv("GCS_BUCKET", raising=False)
    with pytest.raises(RuntimeError, match="GCS_BUCKET"):
        importlib.reload(config)
    # Put the module back the way the rest of the suite expects it.
    monkeypatch.delenv("K_SERVICE")
    importlib.reload(config)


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


def test_eight_chunks_are_synthesized_at_a_time():
    assert config.TTS_CONCURRENCY == 8
