import os
import time

from backend import config, store, store_cloud


def test_an_episode_survives_a_document_round_trip():
    episode = store.Episode(
        key="0123456789abcdef", url="https://example.com/a", host="example.com",
        title="Ein Titel", created="2026-08-09T10:00:00Z", voice="Iapetus",
        language="de", chars=100, words=20, duration=61.5, size_bytes=4096,
        cost_eur=0.02, peaks=[0, 50, 100], chunk_seconds=[30.5, 31.0],
        chapters=[{"title": "Eins", "start": 0.0}, {"title": "Zwei", "start": 30.5}],
        text="Erster Absatz.\n\nZweiter Absatz.",
    )
    assert store_cloud._from_document(store_cloud._to_document(episode)) == episode


def test_a_document_missing_newer_fields_still_loads():
    loaded = store_cloud._from_document({"key": "0123456789abcdef", "title": "Alt"})
    assert loaded.title == "Alt"
    assert loaded.text == ""
    assert loaded.chapters == []


def test_the_scratch_is_pruned_to_its_cap(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "AUDIO_SCRATCH_MB", 24)
    monkeypatch.setattr(store_cloud, "_scratch_dir", lambda: tmp_path)
    for index in range(5):
        path = tmp_path / f"{index:016x}.mp3"
        path.write_bytes(b"x" * 8_000_000)
        os.utime(path, (time.time() - (5 - index) * 100,) * 2)   # index 0 oldest
    keep = f"{4:016x}.mp3"
    store_cloud._prune_scratch(keep)
    remaining = sorted(p.name for p in tmp_path.glob("*.mp3"))
    assert keep in remaining                                  # never evict what is being served
    assert len(remaining) == 3                                # 24 MB of 8 MB files
    assert f"{0:016x}.mp3" not in remaining                   # oldest went first


def test_pruning_never_deletes_the_file_being_served(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "AUDIO_SCRATCH_MB", 1)
    monkeypatch.setattr(store_cloud, "_scratch_dir", lambda: tmp_path)
    keep = f"{7:016x}.mp3"
    (tmp_path / keep).write_bytes(b"x" * 8_000_000)
    store_cloud._prune_scratch(keep)
    assert (tmp_path / keep).exists()
