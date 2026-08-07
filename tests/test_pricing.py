from backend import pricing


def test_calibrated_rate_gives_one_minute_for_a_minute_of_words():
    assert pricing.estimate_seconds(135) == 60.0


def test_estimate_scales_linearly():
    assert pricing.estimate_seconds(270) == 2 * pricing.estimate_seconds(135)


def test_no_words_is_no_audio():
    assert pricing.estimate_seconds(0) == 0.0


def test_one_hour_of_audio_costs_about_eighty_cents():
    # 3600 s * 25 tokens/s = 90,000 tokens at 8.778 EUR/1M.
    # Cross-checks against the project's independent "~$0.90 per hour" note.
    cost = pricing.synthesis_cost_eur(3600.0, chars=0)
    assert 0.75 < cost < 0.85


def test_synthesis_cost_is_dominated_by_audio_not_text():
    audio_only = pricing.synthesis_cost_eur(600.0, chars=0)
    with_text = pricing.synthesis_cost_eur(600.0, chars=20_000)
    assert with_text > audio_only
    assert (with_text - audio_only) / with_text < 0.05


def test_a_typical_episode_lands_in_a_plausible_band():
    # A real cached episode: 16,299 characters, 2,043 words, 988 s of audio.
    total = pricing.actual_total_eur(seconds=988.0, chars=16_299)
    assert 0.15 < total < 0.45


def test_estimate_agrees_with_actual_when_the_guess_is_right():
    words, chars = 2_043, 16_299
    seconds = pricing.estimate_seconds(words)
    assert pricing.estimated_total_eur(words, chars) == pricing.actual_total_eur(
        seconds, chars
    )


def test_long_articles_cost_more_than_short_ones():
    assert pricing.estimated_total_eur(4_000, 32_000) > pricing.estimated_total_eur(
        2_000, 16_000
    )


def test_the_text_step_is_a_real_but_minority_share():
    total = pricing.actual_total_eur(seconds=988.0, chars=16_299)
    text = pricing.narration_cost_eur(16_299)
    assert 0.05 < text / total < 0.40
