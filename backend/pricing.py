"""The cost model. Pure arithmetic — no I/O, no network, no clock.

Not one rate in this module has been checked against a real invoice. They live
together so that a single correction fixes every euro figure the UI shows.
"""

# Calibrated on 2026-08-07 from the six episodes then in backend/cache: four of
# five text/audio pairs clustered at 61 ms per character, i.e. ~135 words per
# minute for this style prompt and these voices.
WORDS_PER_MINUTE = 135.0

# Google bills Gemini audio at 25 tokens per second. That figure is documented
# for Live Translate rather than for gemini-2.5-flash-tts specifically, but it
# reproduces this project's independent "~$0.90 per hour" measurement to within
# 5%, so it is very probably the right constant for both.
AUDIO_TOKENS_PER_SECOND = 25.0

# Rough tokens-per-character for German prose. Only ever applied to text terms,
# which are a small minority of the total, so precision here does not matter.
CHARS_PER_TOKEN = 4.0

# Cloud Text-to-Speech, gemini-2.5-flash-tts, EUR per 1M tokens.
TTS_OUTPUT_EUR_PER_1M = 8.778
TTS_INPUT_EUR_PER_1M = 0.4389

# The content model, USD per 1M tokens, for <= 200,000 input tokens.
# TWO CAVEATS, both worth resolving before trusting a total:
#   1. This rate is documented for regional endpoints, but config.LOCATION
#      defaults to "global".
#   2. It is the 3.5 Flash rate, while config.TEXT_MODEL is gemini-3.6-flash.
TEXT_INPUT_USD_PER_1M = 1.65
TEXT_OUTPUT_USD_PER_1M = 9.00

USD_TO_EUR = 0.86

# The article's own length is never visible to us: url_context fetches the page
# inside Google and we only ever see the narration. Since the content agent is
# instructed not to summarise, assuming the article is about as long as the
# narration is the best estimate available.
ARTICLE_CHARS_PER_NARRATION_CHAR = 1.0


def estimate_seconds(words: int) -> float:
    """Predicted audio length for a narration of `words` words."""
    return words / WORDS_PER_MINUTE * 60.0


def _tokens(chars: float) -> float:
    return chars / CHARS_PER_TOKEN


def synthesis_cost_eur(seconds: float, chars: int) -> float:
    """The speech step. Audio output dominates; text input is rounding error."""
    audio_out = seconds * AUDIO_TOKENS_PER_SECOND * TTS_OUTPUT_EUR_PER_1M / 1e6
    text_in = _tokens(chars) * TTS_INPUT_EUR_PER_1M / 1e6
    return audio_out + text_in


def narration_cost_eur(narration_chars: int) -> float:
    """The content step, converted to EUR."""
    article_chars = narration_chars * ARTICLE_CHARS_PER_NARRATION_CHAR
    text_in = _tokens(article_chars) * TEXT_INPUT_USD_PER_1M / 1e6
    text_out = _tokens(narration_chars) * TEXT_OUTPUT_USD_PER_1M / 1e6
    return (text_in + text_out) * USD_TO_EUR


def estimated_total_eur(words: int, chars: int) -> float:
    """What an episode will cost. Known as soon as the narration exists."""
    return narration_cost_eur(chars) + synthesis_cost_eur(
        estimate_seconds(words), chars
    )


def actual_total_eur(seconds: float, chars: int) -> float:
    """What an episode did cost, using the measured audio length."""
    return narration_cost_eur(chars) + synthesis_cost_eur(seconds, chars)
