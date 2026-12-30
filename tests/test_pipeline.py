"""Unit & integration tests for Clipdot's 6-stage pipeline modules."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from src import config, downloader, renderer, subtitles, transcriber, viral_finder


def test_hardware_detection_returns_valid_capabilities() -> None:
    hw = config.refresh_hardware_cache()
    assert hw.ffmpeg_available is True
    assert hw.ffmpeg_path is not None and Path(hw.ffmpeg_path).exists()
    assert hw.video_encoder in ("h264_nvenc", "libx264")
    assert hw.whisper_device in ("cuda", "cpu")
    assert hw.whisper_compute_type == "int8"
    assert hw.diagnostics


def test_vtt_parser_deduplicates_rolling_youtube_captions(tmp_path: Path) -> None:
    vtt_file = tmp_path / "sample.en.vtt"
    vtt_file.write_text(
        """WEBVTT
Kind: captions
Language: en

00:00:01.000 --> 00:00:03.000
Hello <00:00:01.500><c>everyone</c> welcome back

00:00:03.000 --> 00:00:05.000
Hello everyone welcome back
to the <c>best</c> channel &amp; show

00:00:05.000 --> 00:00:07.000
to the best channel &amp; show
today we test clips
""",
        encoding="utf-8",
    )
    segments = downloader.parse_subtitle_file(vtt_file)
    assert segments
    combined = downloader.format_transcript_blocks(segments)
    assert "[00:01]" in combined
    assert "Hello everyone welcome back" in combined
    assert "best channel & show" in combined
    assert "today we test clips" in combined
    # Rolling repeats should not duplicate phrases
    assert combined.count("Hello everyone welcome back") == 1
    assert combined.count("best channel & show") == 1


def test_heatmap_peak_selection_filters_and_spaces() -> None:
    raw = [
        {"start_time": 10.0, "end_time": 15.0, "value": 0.95},
        {"start_time": 15.0, "end_time": 20.0, "value": 0.90},  # too close to 10s
        {"start_time": 60.0, "end_time": 65.0, "value": 0.80},
        {"start_time": 100.0, "end_time": 105.0, "value": 0.20},  # below threshold
        {"start_time": 140.0, "end_time": 145.0, "value": 0.72},
    ]
    peaks = downloader.extract_top_heatmap_peaks(raw, max_peaks=5, min_gap_seconds=20.0)
    assert [p.start_seconds for p in peaks] == [10.0, 60.0, 140.0]


def test_downloader_configures_js_runtime_and_strips_ansi_403() -> None:
    opts = downloader._base_ydl_opts()
    assert opts.get("remote_components") == ["ejs:github"]
    assert "js_runtimes" in opts and len(opts["js_runtimes"]) >= 1

    wrapped = downloader._wrap_yt_dlp_error(
        RuntimeError("\x1b[0;31mERROR:\x1b[0m unable to download video data: HTTP Error 403: Forbidden")
    )
    assert "\x1b" not in str(wrapped)
    assert "403" in str(wrapped)
    assert "cookies.txt" in str(wrapped)


def test_viral_finder_schema_compatible_with_google_genai() -> None:
    """Verify ViralHighlightsResponse converts cleanly through google-genai's Schema validator."""
    from google.genai import _transformers, types

    schema = _transformers.t_schema(None, viral_finder.ViralHighlightsResponse)
    assert isinstance(schema, types.Schema)
    assert "clips" in (schema.properties or {})


def test_viral_finder_retries_on_429_and_validates_pydantic(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_response = SimpleNamespace(
        usage_metadata=SimpleNamespace(
            prompt_token_count=4120,
            candidates_token_count=380,
            total_token_count=4500,
        ),
        parsed=viral_finder.ViralHighlightsResponse(
            clips=[
                viral_finder.ViralClip(
                    clip_title="Crazy Twist Moment",
                    start_seconds=12.0,
                    end_seconds=50.0,
                    virality_score=9,
                    reason="Opens with a shocking hook and ends on a punchline.",
                ),
                viral_finder.ViralClip(
                    clip_title="Duplicate Overlap",
                    start_seconds=14.0,
                    end_seconds=49.0,
                    virality_score=6,
                    reason="Overlaps heavily with clip 1 and should be filtered out.",
                ),
                viral_finder.ViralClip(
                    clip_title="Second Great Story",
                    start_seconds=90.0,
                    end_seconds=150.0,  # exceeds duration=120 -> clamped to 120
                    virality_score=8,
                    reason="High-energy reveal that stands alone cleanly.",
                ),
            ]
        )
    )

    calls = {"count": 0}

    def fake_generate_content(**kwargs):
        calls["count"] += 1
        if calls["count"] == 1:
            raise RuntimeError("429 RESOURCE_EXHAUSTED: quota exceeded, retry in 0.01s")
        assert kwargs["model"] == config.DEFAULT_GEMINI_MODEL
        assert kwargs["config"].response_mime_type == "application/json"
        assert kwargs["config"].response_schema is viral_finder.ViralHighlightsResponse
        return fake_response

    fake_client = MagicMock()
    fake_client.models.generate_content.side_effect = fake_generate_content

    monkeypatch.setattr(viral_finder.time, "sleep", lambda _: None)
    status_messages: list[str] = []
    captured_usage: list[viral_finder.GeminiUsageMetadata] = []

    with patch.object(viral_finder.genai, "Client", return_value=fake_client):
        clips = viral_finder.find_viral_clips(
            api_key="test-key-123",
            title="Test Video",
            duration_seconds=120.0,
            transcript_text="[00:12] Wait until you hear this twist!",
            heatmap_peaks=[downloader.HeatmapPeak(12.0, 18.0, 0.92)],
            clip_count=3,
            base_backoff_seconds=0.01,
            status_callback=status_messages.append,
            usage_callback=captured_usage.append,
        )

    assert calls["count"] == 2
    assert len(status_messages) == 1
    assert len(clips) == 2
    assert clips[0].clip_title == "Crazy Twist Moment"
    assert clips[1].end_seconds == 120.0  # clamped cleanly to video duration
    assert len(captured_usage) == 1
    assert captured_usage[0].prompt_tokens == 4120
    assert captured_usage[0].output_tokens == 380
    assert captured_usage[0].total_tokens == 4500


def test_viral_finder_auto_falls_back_on_503_unavailable(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_response = SimpleNamespace(
        parsed=viral_finder.ViralHighlightsResponse(
            clips=[
                viral_finder.ViralClip(
                    clip_title="Fallback Success Clip",
                    start_seconds=5.0,
                    end_seconds=40.0,
                    virality_score=8,
                    reason="Great hook recovered via fallback model.",
                )
            ]
        )
    )

    models_tried: list[str] = []

    def fake_generate_content(**kwargs):
        models_tried.append(kwargs["model"])
        if kwargs["model"] == "gemini-3.8-flash":
            raise RuntimeError("503 UNAVAILABLE: This model is currently experiencing high demand.")
        return fake_response

    fake_client = MagicMock()
    fake_client.models.generate_content.side_effect = fake_generate_content
    monkeypatch.setattr(viral_finder.time, "sleep", lambda _: None)

    with patch.object(viral_finder.genai, "Client", return_value=fake_client):
        clips = viral_finder.find_viral_clips(
            api_key="test-key-123",
            title="Test Video",
            duration_seconds=120.0,
            transcript_text="[00:05] Lightning steak cooking test!",
            model="gemini-3.8-flash",
            max_retries=1,
            base_backoff_seconds=0.01,
        )

    assert models_tried == ["gemini-3.8-flash", "gemini-3.8-flash", "gemini-4-hydrogen"]
    assert len(clips) == 1
    assert clips[0].clip_title == "Fallback Success Clip"


def test_viral_finder_ollama_local_ai_parses_structured_json() -> None:
    fake_resp = MagicMock()
    fake_resp.status_code = 200
    fake_resp.json.return_value = {
        "message": {
            "content": (
                '{"clips": [{"clip_title": "Local AI Pick", "start_seconds": 10.0, '
                '"end_seconds": 48.0, "virality_score": 9, '
                '"reason": "Strong opening question and funny payoff."}]}'
            )
        },
        "prompt_eval_count": 1200,
        "eval_count": 95,
    }
    captured_usage: list[viral_finder.GeminiUsageMetadata] = []

    with patch.object(viral_finder.requests, "post", return_value=fake_resp) as mock_post:
        clips = viral_finder.find_viral_clips_ollama(
            title="Local Test Video",
            duration_seconds=180.0,
            transcript_text="[00:10] Wait, did that actually just happen?!",
            model="qwen2.5:3b",
            clip_count=2,
            usage_callback=captured_usage.append,
        )

    assert mock_post.called
    assert len(clips) == 1
    assert clips[0].clip_title == "Local AI Pick"
    assert captured_usage[0].model == "ollama/qwen2.5:3b"
    assert captured_usage[0].total_tokens == 1295


def test_viral_finder_offline_heatmap_and_transcript_scoring() -> None:
    segments = [
        downloader.TranscriptSegment(0.0, 12.0, "Welcome back everyone to a brand new video today."),
        downloader.TranscriptSegment(12.0, 28.0, "Wait, you will never believe this insane secret!"),
        downloader.TranscriptSegment(28.0, 48.0, "Here is the shocking truth about how it works."),
        downloader.TranscriptSegment(48.0, 65.0, "And that completely changed everything forever!"),
        downloader.TranscriptSegment(65.0, 95.0, "Let's test the second crazy impossible experiment now?"),
        downloader.TranscriptSegment(95.0, 125.0, "Finally, it actually survived without breaking!"),
    ]
    peaks = [downloader.HeatmapPeak(start_seconds=20.0, end_seconds=26.0, intensity=0.95)]

    clips = viral_finder.find_viral_clips_offline(
        title="Offline Test Video",
        duration_seconds=125.0,
        transcript_segments=segments,
        heatmap_peaks=peaks,
        clip_count=2,
        min_duration=25,
        max_duration=55,
    )
    assert len(clips) == 2
    assert all(0.0 <= c.start_seconds < c.end_seconds <= 125.0 for c in clips)
    assert any("Most Replayed" in c.reason for c in clips)


def test_ass_subtitle_generation_colors_and_active_highlight(tmp_path: Path) -> None:
    assert subtitles.hex_to_ass_color("#FFFF00") == "&H0000FFFF"
    assert subtitles.hex_to_ass_color("#FFFFFF") == "&H00FFFFFF"
    assert subtitles.hex_to_ass_color("#00F0FF") == "&H00FFF000"

    words = [
        transcriber.WordTimestamp("Wait", 0.10, 0.40),
        transcriber.WordTimestamp("what", 0.42, 0.70),
        transcriber.WordTimestamp("happened?", 0.72, 1.15),
        transcriber.WordTimestamp("No", 2.00, 2.25),
        transcriber.WordTimestamp("way!", 2.28, 2.75),
    ]
    ass_path = subtitles.generate_ass_file(
        words=words,
        output_path=tmp_path / "captions.ass",
        preset_name="TikTok Classic (Yellow Highlight)",
    )
    content = ass_path.read_text(encoding="utf-8")
    assert "PlayResX: 1080" in content
    assert "PlayResY: 1920" in content
    assert "&H0000FFFF" in content  # bright yellow highlight
    dialogue_lines = [line for line in content.splitlines() if line.startswith("Dialogue:")]
    assert len(dialogue_lines) == 5  # one active-word event per word
    assert "WAIT" in dialogue_lines[0]
    assert "HAPPENED?" in dialogue_lines[2]


def test_renderer_cut_and_vertical_burn_on_synthetic_video(tmp_path: Path) -> None:
    """Verify Stage 3 cut + Stage 5 .ass + Stage 6 single-pass 9:16 crop & burn on Windows."""
    hw = config.detect_hardware()
    assert hw.ffmpeg_path is not None

    # Create a 6-second 1280x720 16:9 test MP4 with tone audio
    source_mp4 = tmp_path / "source_16x9.mp4"
    import subprocess

    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1280x720:rate=30:duration=6",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=6",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(source_mp4),
        ],
        check=True,
    )

    clip_dir = tmp_path / "clip_01"
    raw_clip = renderer.cut_raw_clip(
        source_video=source_mp4,
        output_path=clip_dir / "raw_clip.mp4",
        start_seconds=1.5,
        end_seconds=4.5,
    )
    assert raw_clip.exists()
    raw_info = renderer.probe_video(raw_clip)
    assert 2.5 <= raw_info.duration <= 3.5

    words = [
        transcriber.WordTimestamp("Testing", 0.2, 0.8),
        transcriber.WordTimestamp("vertical", 0.85, 1.5),
        transcriber.WordTimestamp("captions!", 1.55, 2.3),
    ]
    ass_path = subtitles.generate_ass_file(words, clip_dir / "captions.ass")

    final_mp4 = tmp_path / "output" / "final_short.mp4"
    rendered_path, encoder_used = renderer.render_vertical_clip(
        raw_clip_path=raw_clip,
        output_path=final_mp4,
        ass_path=ass_path,
    )
    assert rendered_path.exists()
    assert rendered_path.stat().st_size > 10_000
    assert encoder_used in ("h264_nvenc", "libx264")

    final_info = renderer.probe_video(rendered_path)
    assert final_info.width == 1080
    assert final_info.height == 1920
    assert 2.5 <= final_info.duration <= 3.5

    # Verify runtime NVENC -> libx264 fallback never crashes even if NVENC is forced on incompatible driver
    fallback_mp4 = tmp_path / "output" / "fallback_short.mp4"
    fb_path, fb_encoder = renderer.render_vertical_clip(
        raw_clip_path=raw_clip,
        output_path=fallback_mp4,
        ass_path=ass_path,
        use_nvenc=True,
    )
    assert fb_path.exists()
    assert fb_encoder in ("h264_nvenc", "libx264")

    # Verify zoomed-in custom crop (crop_zoom > 1.0) & wide blur-backdrop crop (crop_zoom < 1.0)
    zoomed_mp4 = tmp_path / "output" / "zoomed_short.mp4"
    z_path, _ = renderer.render_vertical_clip(
        raw_clip_path=raw_clip,
        output_path=zoomed_mp4,
        ass_path=ass_path,
        crop_zoom=1.4,
        crop_x=-0.5,
        crop_y=0.25,
    )
    z_info = renderer.probe_video(z_path)
    assert z_info.width == 1080 and z_info.height == 1920

    wide_mp4 = tmp_path / "output" / "wide_short.mp4"
    w_path, _ = renderer.render_vertical_clip(
        raw_clip_path=raw_clip,
        output_path=wide_mp4,
        ass_path=ass_path,
        crop_zoom=0.58,
        crop_x=0.3,
        crop_y=0.0,
    )
    w_info = renderer.probe_video(w_path)
    assert w_info.width == 1080 and w_info.height == 1920


def test_no_forbidden_libraries_imported() -> None:
    """Guardrail: Strictly no moviepy or deprecated google-generativeai anywhere in src/ or app.py."""
    root = Path(__file__).resolve().parent.parent
    files = list((root / "src").glob("*.py")) + [root / "app.py"]
    for py_file in files:
        text = py_file.read_text(encoding="utf-8")
        assert "moviepy" not in text.lower(), f"Forbidden moviepy reference in {py_file.name}"
        assert "google.generativeai" not in text.lower(), f"Forbidden google-generativeai in {py_file.name}"
        assert "google-generativeai" not in text.lower(), f"Forbidden google-generativeai in {py_file.name}"


def test_api_key_env_persistence(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    temp_env = tmp_path / ".env"
    monkeypatch.setattr(config, "ENV_FILE", temp_env)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)

    assert config.load_api_key() == ""
    config.save_api_key("AIzaTestKey12345")
    assert temp_env.exists()
    assert config.load_api_key() == "AIzaTestKey12345"

    config.save_api_key("")
    assert config.load_api_key() == ""


def test_transcriber_cuda_runtime_error_falls_back_to_cpu(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import numpy as np

    dummy_clip = tmp_path / "dummy.mp4"
    dummy_clip.write_bytes(b"fake")

    monkeypatch.setattr(transcriber, "_CUDA_RUNTIME_FAILED", False)
    monkeypatch.setattr(transcriber, "_select_device_and_compute", lambda: ("cuda", "int8"))
    monkeypatch.setattr(
        transcriber,
        "_decode_audio_ffmpeg",
        lambda _path: np.zeros(16000, dtype=np.float32),
    )

    attempted_devices: list[str] = []

    def fake_run(audio_array, model_size, device, compute_type, vad_filter=True, cancel_event=None):
        attempted_devices.append(device)
        if device == "cuda":
            raise RuntimeError("Could not locate cudnn_ops64_9.dll")
        return [transcriber.WordTimestamp("hello", 0.0, 0.5)]

    monkeypatch.setattr(transcriber, "_run_word_transcription", fake_run)

    words, actual_device = transcriber.transcribe_clip_words(dummy_clip, model_size="base")
    assert attempted_devices == ["cuda", "cpu"]
    assert actual_device == "cpu"
    assert len(words) == 1 and words[0].word == "hello"
    # Reset flag so subsequent tests stay clean
    monkeypatch.setattr(transcriber, "_CUDA_RUNTIME_FAILED", False)


def test_streamlit_app_renders_cleanly_with_apptest() -> None:
    from streamlit.testing.v1 import AppTest

    app_path = Path(__file__).resolve().parent.parent / "app.py"
    at = AppTest.from_file(str(app_path), default_timeout=30)
    at.run()
    assert not at.exception, f"Streamlit app raised exception: {at.exception}"
    # Verify sidebar controls from blueprint Phase 3 are present
    assert len(at.sidebar.selectbox) >= 3  # Gemini model, Whisper model, Caption preset
    assert len(at.sidebar.slider) >= 2  # Clip count, Duration range
    assert len(at.text_input) >= 1  # YouTube URL input
    assert len(at.button) >= 1  # Generate Viral Clips button

    # Clicking Generate with an empty URL should display a friendly warning, not crash
    at.button[0].click().run()
    assert not at.exception
    assert len(at.warning) >= 1


def test_fastapi_server_bootstrap_and_health() -> None:
    from fastapi.testclient import TestClient

    import server

    client = TestClient(server.app)
    health = client.get("/api/health")
    assert health.status_code == 200
    assert health.json() == {"status": "ok"}

    boot = client.get("/api/bootstrap")
    assert boot.status_code == 200
    payload = boot.json()
    assert "hardware" in payload
    assert "config" in payload
    assert "usage" in payload
    assert "daily_limit" not in payload["usage"]
    assert "total_tokens_today" in payload["usage"]
    assert "requests_today" in payload["usage"]
    assert "recent_jobs" in payload
    assert payload["config"]["default_gemini_model"] == config.DEFAULT_GEMINI_MODEL


def test_fastapi_clip_edit_preview_and_delete(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import json
    import subprocess
    from fastapi.testclient import TestClient

    import server

    hw = config.detect_hardware()
    assert hw.ffmpeg_path is not None

    fake_out = tmp_path / "output"
    fake_temp = tmp_path / "temp"
    slug_dir = fake_out / "sample_video_abc123"
    slug_dir.mkdir(parents=True)
    clip_mp4 = slug_dir / "01_original_clip.mp4"

    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=540x960:d=2",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            str(clip_mp4),
        ],
        check=True,
    )

    manifest = {
        "video_title": "Sample Video",
        "video_url": "https://www.youtube.com/watch?v=abc123",
        "video_duration": 120.0,
        "clips": [
            {
                "index": 1,
                "clip_title": "Original Title",
                "start_seconds": 10.0,
                "end_seconds": 40.0,
                "virality_score": 8,
                "reason": "Original reason",
                "file_path": str(clip_mp4),
                "word_count": 20,
                "encoder_used": "libx264",
                "whisper_device_used": "cpu",
                "crop_zoom": 1.0,
                "crop_x": 0.0,
                "crop_y": 0.0,
            }
        ],
    }
    (slug_dir / "clips_metadata.json").write_text(json.dumps(manifest), encoding="utf-8")

    monkeypatch.setattr(server, "OUTPUT_DIR", fake_out)
    monkeypatch.setattr(server, "TEMP_DIR", fake_temp)

    client = TestClient(server.app)

    # 1. Metadata-only edit (no re-render)
    patch_resp = client.patch(
        "/api/clips/sample_video_abc123/1",
        json={
            "clip_title": "Updated Viral Title",
            "reason": "Updated punchy hook.",
            "start_seconds": 10.0,
            "end_seconds": 40.0,
            "crop_zoom": 1.0,
            "crop_x": 0.0,
            "crop_y": 0.0,
        },
    )
    assert patch_resp.status_code == 200
    patch_body = patch_resp.json()
    assert patch_body["rerendered"] is False
    assert patch_body["clip"]["clip_title"] == "Updated Viral Title"
    assert patch_body["clip"]["reason"] == "Updated punchy hook."

    # 2. Preview frame endpoint
    frame_resp = client.get("/api/clips/sample_video_abc123/1/frame")
    assert frame_resp.status_code == 200
    assert frame_resp.headers["content-type"].startswith("image/jpeg")
    assert len(frame_resp.content) > 500

    # 3. Delete clip endpoint (removes MP4 and cleans up empty folder)
    del_resp = client.delete("/api/clips/sample_video_abc123/1")
    assert del_resp.status_code == 200
    assert not clip_mp4.exists()
    assert not slug_dir.exists()
    assert del_resp.json()["recent_jobs"] == []


def test_desktop_bridge_save_clip_copies_mp4(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import desktop

    fake_out = tmp_path / "output"
    slug_dir = fake_out / "demo_video"
    slug_dir.mkdir(parents=True)
    src_mp4 = slug_dir / "01_clip.mp4"
    src_mp4.write_bytes(b"mp4-binary-payload")
    dest_mp4 = tmp_path / "saved" / "my_short.mp4"

    class FakeWindow:
        def create_file_dialog(self, *_args, **_kwargs):
            return (str(dest_mp4),)

    monkeypatch.setattr(desktop, "OUTPUT_DIR", fake_out)
    bridge = desktop.DesktopBridge()
    bridge._window = FakeWindow()

    # Ensure pywebview JS API introspector will NOT recurse into WinForms window objects
    assert not hasattr(bridge, "window")
    res = bridge.save_clip("demo_video", "01_clip.mp4")
    assert res["saved"] is True
    assert dest_mp4.exists()
    assert dest_mp4.read_bytes() == b"mp4-binary-payload"


def test_renderer_split_screen_and_uncropped_draft_and_cancel(tmp_path: Path) -> None:
    """Verify split-screen 9:16 layout, uncropped 16:9 draft copy, and instant FFmpeg cancellation."""
    import subprocess
    import threading

    hw = config.detect_hardware()
    assert hw.ffmpeg_path is not None

    raw_clip = tmp_path / "raw_16x9.mp4"
    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1280x720:rate=30:duration=3",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=3",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(raw_clip),
        ],
        check=True,
    )

    words = [
        transcriber.WordTimestamp("Split", 0.2, 0.8),
        transcriber.WordTimestamp("screen!", 0.85, 1.6),
    ]
    ass_path = subtitles.generate_ass_file(words, tmp_path / "captions.ass")

    # 1. Split-screen (top facecam + bottom gameplay) -> 1080x1920
    split_mp4 = tmp_path / "split_short.mp4"
    s_path, s_enc = renderer.render_vertical_clip(
        raw_clip_path=raw_clip,
        output_path=split_mp4,
        ass_path=ass_path,
        layout_mode="split",
        split_ratio=0.38,
        face_x=0.75,
        face_y=-0.75,
        face_zoom=2.4,
        game_x=0.0,
        game_y=0.0,
        game_zoom=1.1,
    )
    assert s_path.exists()
    assert s_enc in ("h264_nvenc", "libx264")
    s_info = renderer.probe_video(s_path)
    assert s_info.width == 1080 and s_info.height == 1920

    # 2. Uncropped draft -> fast stream copy preserving 1280x720 16:9 ratio
    draft_mp4 = tmp_path / "draft_16x9.mp4"
    d_path, d_enc = renderer.render_vertical_clip(
        raw_clip_path=raw_clip,
        output_path=draft_mp4,
        ass_path=ass_path,
        layout_mode="uncropped",
    )
    assert d_path.exists()
    assert d_enc == "copy (draft)"
    d_info = renderer.probe_video(d_path)
    assert d_info.width == 1280 and d_info.height == 720

    # 3. Pre-set cancel_event stops FFmpeg immediately with JobCancelledError
    cancel_ev = threading.Event()
    cancel_ev.set()
    with pytest.raises(config.JobCancelledError):
        renderer.render_vertical_clip(
            raw_clip_path=raw_clip,
            output_path=tmp_path / "should_not_exist.mp4",
            layout_mode="fill",
            cancel_event=cancel_ev,
        )


def test_fastapi_fast_workspace_reuse_without_whisper(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Changing layout/crop on a clip with saved .workspace/ must NOT re-run Whisper or download."""
    import json
    import subprocess
    from fastapi.testclient import TestClient

    import server

    hw = config.detect_hardware()
    assert hw.ffmpeg_path is not None

    fake_out = tmp_path / "output"
    fake_temp = tmp_path / "temp"
    slug_dir = fake_out / "streamer_game_xyz999"
    ws_dir = slug_dir / ".workspace" / "clip_01"
    ws_dir.mkdir(parents=True)

    raw_clip = ws_dir / "raw_clip.mp4"
    draft_mp4 = slug_dir / "01_clutch_moment.mp4"
    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1280x720:rate=30:duration=3",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=3",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(raw_clip),
        ],
        check=True,
    )
    draft_mp4.write_bytes(raw_clip.read_bytes())
    (ws_dir / "words.json").write_text(
        json.dumps([{"word": "Clutch!", "start": 0.2, "end": 0.9, "probability": 0.99}]),
        encoding="utf-8",
    )

    manifest = {
        "video_title": "Streamer Clutch",
        "video_url": "https://www.youtube.com/watch?v=xyz999",
        "video_duration": 180.0,
        "caption_preset": config.DEFAULT_CAPTION_PRESET,
        "whisper_model": "base",
        "clips": [
            {
                "index": 1,
                "clip_title": "Clutch Moment",
                "start_seconds": 15.0,
                "end_seconds": 45.0,
                "virality_score": 9,
                "reason": "Insane final round.",
                "file_path": str(draft_mp4),
                "word_count": 1,
                "encoder_used": "copy (draft)",
                "whisper_device_used": "cpu",
                "layout_mode": "uncropped",
                "crop_zoom": 1.0,
                "crop_x": 0.0,
                "crop_y": 0.0,
                "split_ratio": 0.36,
                "face_x": 0.78,
                "face_y": -0.75,
                "face_zoom": 2.4,
                "game_x": 0.0,
                "game_y": 0.0,
                "game_zoom": 1.1,
            }
        ],
    }
    (slug_dir / "clips_metadata.json").write_text(json.dumps(manifest), encoding="utf-8")

    monkeypatch.setattr(server, "OUTPUT_DIR", fake_out)
    monkeypatch.setattr(server, "TEMP_DIR", fake_temp)

    def _forbidden(*_args, **_kwargs):
        raise AssertionError("Should reuse saved .workspace/ without re-downloading or re-running Whisper!")

    monkeypatch.setattr(server, "transcribe_clip_words", _forbidden)
    monkeypatch.setattr(server, "_ensure_source_video_cached", _forbidden)

    client = TestClient(server.app)
    resp = client.patch(
        "/api/clips/streamer_game_xyz999/1",
        json={
            "clip_title": "Clutch Moment",
            "reason": "Insane final round.",
            "start_seconds": 15.0,
            "end_seconds": 45.0,
            "layout_mode": "split",
            "crop_zoom": 1.0,
            "crop_x": 0.0,
            "crop_y": 0.0,
            "split_ratio": 0.40,
            "face_x": -0.78,
            "face_y": -0.75,
            "face_zoom": 2.5,
            "game_x": 0.0,
            "game_y": 0.0,
            "game_zoom": 1.15,
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    # Default framing edit must be INSTANT (zero FFmpeg re-render, zero Whisper, zero download!)
    assert body["rerendered"] is False
    assert body["instant_saved"] is True
    assert body["reused_workspace"] is True
    assert body["clip"]["layout_mode"] == "split"
    assert body["clip"]["has_raw_workspace"] is True
    assert body["clip"]["render_dirty"] is True
    assert body["clip"]["raw_video_url"].startswith("/api/clips/streamer_game_xyz999/1/raw")

    # Live preview raw video endpoint serves the uncropped workspace clip
    raw_resp = client.get("/api/clips/streamer_game_xyz999/1/raw")
    assert raw_resp.status_code == 200
    assert raw_resp.headers["content-type"].startswith("video/mp4")

    # Export endpoint bakes the final 1080x1920 Split Screen MP4 on demand (still zero Whisper/download!)
    exp_resp = client.post("/api/clips/streamer_game_xyz999/1/export")
    assert exp_resp.status_code == 200, exp_resp.text
    exp_body = exp_resp.json()
    assert exp_body["baked"] is True
    assert exp_body["clip"]["render_dirty"] is False

    out_info = renderer.probe_video(Path(exp_body["clip"]["file_path"]))
    assert out_info.width == 1080 and out_info.height == 1920


def test_viral_finder_ollama_qwen3_disables_thinking_and_dynamic_ctx() -> None:
    """Verify qwen3 models disable thinking tokens, cap num_predict, and size num_ctx dynamically."""
    sent_payloads: list[dict] = []

    def fake_post(_url, json=None, timeout=None):
        sent_payloads.append(dict(json or {}))
        resp = MagicMock()
        # Simulate HTTP 400 on first call (older Ollama) to also test fallback cleanly
        if len(sent_payloads) == 1:
            resp.status_code = 400
            resp.text = "unknown field think"
            return resp
        resp.status_code = 200
        resp.json.return_value = {
            "message": {
                "content": (
                    '{"clips": [{"clip_title": "Qwen3 Pick", "start_seconds": 5.0, '
                    '"end_seconds": 42.0, "virality_score": 9, '
                    '"reason": "Fast non-thinking structured selection."}]}'
                )
            },
            "prompt_eval_count": 800,
            "eval_count": 70,
        }
        return resp

    with patch.object(viral_finder.requests, "post", side_effect=fake_post):
        clips = viral_finder.find_viral_clips_ollama(
            title="MMA Test",
            duration_seconds=300.0,
            transcript_text="[00:05] Does MMA actually work in a street fight?",
            model="qwen3:1.7b",
            clip_count=1,
        )

    assert len(clips) == 1
    assert clips[0].clip_title == "Qwen3 Pick"
    assert len(sent_payloads) == 2
    assert sent_payloads[0]["think"] is False
    assert sent_payloads[0]["options"]["num_predict"] == 1024
    assert sent_payloads[0]["options"]["num_ctx"] == 4096
    assert "think" not in sent_payloads[1]


def test_local_video_metadata_loader_and_sidecar_captions(tmp_path: Path) -> None:
    """Verify Stage 1 local file ingestion prep probes local MP4 + optional .srt captions."""
    import subprocess

    hw = config.detect_hardware()
    assert hw.ffmpeg_path is not None

    local_mp4 = tmp_path / "my_stream_highlight.mp4"
    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=640x360:d=4",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            str(local_mp4),
        ],
        check=True,
    )
    local_mp4.with_suffix(".srt").write_text(
        "1\n00:00:00,500 --> 00:00:03,000\nWelcome to this local clip test!\n",
        encoding="utf-8",
    )

    meta = downloader.load_local_video_metadata(local_mp4, tmp_path / "job")
    assert meta.title == "my stream highlight"
    assert 3.5 <= meta.duration <= 4.5
    assert meta.transcript_source == "local_sidecar"
    assert "Welcome to this local clip test!" in meta.transcript_text


def test_fastapi_cancel_job_endpoint() -> None:
    from fastapi.testclient import TestClient

    import server

    job = server.PipelineJob(job_id="canceltest1")
    server._JOBS[job.job_id] = job
    try:
        client = TestClient(server.app)
        resp = client.post(f"/api/jobs/{job.job_id}/cancel")
        assert resp.status_code == 200
        assert resp.json()["cancelling"] is True
        assert job.cancel_event.is_set() is True
    finally:
        server._JOBS.pop(job.job_id, None)


def test_desktop_titlebar_colorref_and_bridge_theme_sync() -> None:
    import desktop

    assert desktop._hex_to_colorref("#FAF6E9") == 0x00E9F6FA
    assert desktop._hex_to_colorref("#181715") == 0x00151718
    bridge = desktop.DesktopBridge()
    res = bridge.set_titlebar_theme("dark")
    assert res == {"applied": False, "mode": "dark"}


def test_prompt_presets_and_custom_prompt_injected_in_llm_prompt() -> None:
    prompt = viral_finder._build_prompt(
        title="Valorant Ranked Clutch",
        duration_seconds=420.0,
        transcript_text="[01:10] Bro no way I just clutched that 1v4!",
        clip_count=3,
        min_duration=25,
        max_duration=55,
        prompt_preset="gaming",
        custom_prompt="Focus on 1v4 clutches and funny fails; skip lobby waiting.",
    )
    assert "Selected Content Scenario — Gaming & Streamer:" in prompt
    assert "User Custom Direction (HIGHEST PRIORITY" in prompt
    assert "Focus on 1v4 clutches and funny fails; skip lobby waiting." in prompt


def test_offline_mode_respects_custom_prompt_positive_and_skip_cues() -> None:
    pos, avoid = viral_finder._parse_custom_prompt_keywords(
        "Focus on takedown technique and striking; skip sponsor reads."
    )
    assert "takedown" in pos and "technique" in pos
    assert "sponsor" in avoid

    segments = [
        downloader.TranscriptSegment(0.0, 35.0, "Today's video is sponsored by this amazing sponsor VPN offer!"),
        downloader.TranscriptSegment(35.0, 75.0, "Here is the exact takedown technique and striking counter that works."),
    ]
    clips = viral_finder.find_viral_clips_offline(
        title="MMA Breakdown",
        duration_seconds=75.0,
        transcript_segments=segments,
        clip_count=1,
        min_duration=25,
        max_duration=45,
        prompt_preset="educational",
        custom_prompt="Focus on takedown technique and striking; skip sponsor reads.",
    )
    assert len(clips) == 1
    assert clips[0].start_seconds >= 30.0


def test_entitlements_gate_pro_custom_prompts_on_free_tier(monkeypatch: pytest.MonkeyPatch) -> None:
    from fastapi.testclient import TestClient

    import server

    client = TestClient(server.app)

    boot = client.get("/api/bootstrap").json()
    preset_ids = [p["id"] for p in boot["config"]["prompt_presets"]]
    assert preset_ids == ["general", "podcast", "gaming", "storytime", "educational", "comedy"]
    assert boot["entitlements"]["pro_features"]["pro_custom_prompts"]["enabled"] is True

    # Simulate Free-tier gating: non-default scenario or custom prompt must return 403
    monkeypatch.setenv("CLIPDOT_TIER", "free")
    resp = client.post(
        "/api/jobs",
        json={
            "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "ai_provider": "offline",
            "prompt_preset": "gaming",
            "custom_prompt": "Find the funniest rage moments",
        },
    )
    assert resp.status_code == 403
    assert "Pro" in resp.json()["detail"]


def test_sanitize_clips_strictly_enforces_min_and_max_duration() -> None:
    """Small LLMs often return 16s single-block clips or 75s runaways; Python must enforce [min, max]."""
    segments = [
        downloader.TranscriptSegment(0.0, 20.0, "Intro block."),
        downloader.TranscriptSegment(20.0, 32.0, "Second block completes the thought."),
        downloader.TranscriptSegment(100.0, 116.0, "Short block."),
        downloader.TranscriptSegment(116.0, 129.0, "Follow-up payoff block."),
        downloader.TranscriptSegment(200.0, 234.0, "Longer section."),
        downloader.TranscriptSegment(234.0, 280.0, "Too long continuation."),
    ]
    raw_clips = [
        viral_finder.ViralClip(
            clip_title="Too Short 1", start_seconds=0.0, end_seconds=16.0, virality_score=9, reason="Short clip."
        ),
        viral_finder.ViralClip(
            clip_title="Too Short 2", start_seconds=100.0, end_seconds=116.0, virality_score=8, reason="Another 16s clip."
        ),
        viral_finder.ViralClip(
            clip_title="Too Long", start_seconds=200.0, end_seconds=275.0, virality_score=7, reason="Overshot 40s max."
        ),
    ]
    sanitized = viral_finder._sanitize_clips(
        clips=raw_clips,
        video_duration=300.0,
        clip_count=3,
        min_duration=25,
        max_duration=40,
        transcript_segments=segments,
    )
    assert len(sanitized) == 3
    for c in sanitized:
        dur = c.end_seconds - c.start_seconds
        assert 25.0 <= dur <= 40.0, f"{c.clip_title} had duration {dur}s outside [25, 40]"
    # Verify speech boundary snapping worked cleanly
    assert sanitized[0].end_seconds == 32.0
    assert sanitized[1].end_seconds == 129.0
    assert sanitized[2].end_seconds == 234.0
    # Verify auto-derived hook_text when omitted by LLM
    assert sanitized[0].hook_text == "Too Short 1"


def test_ass_top_hook_banner_and_custom_caption_position(tmp_path: Path) -> None:
    """Verify .ass emits Layer 1 Top Hook Banner + exact custom caption Y position and scale."""
    words = [
        transcriber.WordTimestamp("Why", 0.1, 0.4),
        transcriber.WordTimestamp("doomscrolling", 0.45, 1.0),
        transcriber.WordTimestamp("hurts", 1.05, 1.5),
    ]
    ass_path = subtitles.generate_ass_file(
        words=words,
        output_path=tmp_path / "hook_and_caps.ass",
        preset_name="Neon Cyan Pop",
        caption_enabled=True,
        caption_position_y=0.62,
        caption_scale=1.25,
        hook_enabled=True,
        hook_text="Why doomscrolling is an addiction",
        hook_style="pill",
        hook_y=0.14,
        hook_scale=1.1,
        clip_duration=35.0,
    )
    content = ass_path.read_text(encoding="utf-8")
    assert "Style: Hook," in content
    assert "Dialogue: 1,0:00:00.00," in content
    assert r"\an5\pos(540,269)" in content  # 0.14 * 1920 = 268.8 -> 269
    assert "Why doomscrolling" in content
    assert r"\an5\pos(540,1190)" in content  # 0.62 * 1920 = 1190.4 -> 1190

    # Verify captions can be toggled off while keeping Top Hook Banner active
    hook_only = subtitles.build_ass_content(
        words=words,
        caption_enabled=False,
        hook_enabled=True,
        hook_text="Why doomscrolling is an addiction",
        hook_style="highlight",
        hook_y=0.12,
    )
    dialogue_lines = [line for line in hook_only.splitlines() if line.startswith("Dialogue:")]
    assert len(dialogue_lines) == 1
    assert dialogue_lines[0].startswith("Dialogue: 1,")


def test_fastapi_instant_hook_and_caption_edit_and_words_endpoint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Editing hook text/style/position or caption style/position must save instantly with zero FFmpeg."""
    import json
    import subprocess
    from fastapi.testclient import TestClient

    import server

    hw = config.detect_hardware()
    assert hw.ffmpeg_path is not None

    fake_out = tmp_path / "output"
    fake_temp = tmp_path / "temp"
    slug_dir = fake_out / "hook_demo_123"
    ws_dir = slug_dir / ".workspace" / "clip_01"
    ws_dir.mkdir(parents=True)

    raw_clip = ws_dir / "raw_clip.mp4"
    out_mp4 = slug_dir / "01_doomscrolling.mp4"
    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=navy:s=640x360:d=2",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            str(raw_clip),
        ],
        check=True,
    )
    out_mp4.write_bytes(raw_clip.read_bytes())
    (ws_dir / "words.json").write_text(
        json.dumps([{"word": "Doomscrolling", "start": 0.2, "end": 1.1, "probability": 0.99}]),
        encoding="utf-8",
    )

    manifest = {
        "video_title": "Phone Addiction",
        "video_url": "https://www.youtube.com/watch?v=123",
        "video_duration": 120.0,
        "caption_preset": config.DEFAULT_CAPTION_PRESET,
        "whisper_model": "base",
        "clips": [
            {
                "index": 1,
                "clip_title": "Phone Addiction",
                "hook_text": "Why doomscrolling is an addiction",
                "hook_enabled": True,
                "hook_style": "pill",
                "hook_y": 0.14,
                "hook_scale": 1.0,
                "caption_enabled": True,
                "caption_preset": config.DEFAULT_CAPTION_PRESET,
                "caption_position_y": 0.78,
                "caption_scale": 1.0,
                "start_seconds": 10.0,
                "end_seconds": 40.0,
                "virality_score": 9,
                "reason": "Strong hook.",
                "file_path": str(out_mp4),
                "word_count": 1,
                "encoder_used": "libx264",
                "whisper_device_used": "cpu",
                "layout_mode": "fill",
            }
        ],
    }
    (slug_dir / "clips_metadata.json").write_text(json.dumps(manifest), encoding="utf-8")

    monkeypatch.setattr(server, "OUTPUT_DIR", fake_out)
    monkeypatch.setattr(server, "TEMP_DIR", fake_temp)

    def _forbidden(*_args, **_kwargs):
        raise AssertionError("Should not re-run Whisper or download on instant hook/caption edit!")

    monkeypatch.setattr(server, "transcribe_clip_words", _forbidden)

    client = TestClient(server.app)

    # 1. Verify /words endpoint returns saved Whisper timestamps for live preview
    words_resp = client.get("/api/clips/hook_demo_123/1/words")
    assert words_resp.status_code == 200
    assert words_resp.json()["words"][0]["word"] == "Doomscrolling"

    # 2. Instant edit of hook text + style + caption preset + caption Y position -> ZERO re-render!
    patch_resp = client.patch(
        "/api/clips/hook_demo_123/1",
        json={
            "clip_title": "Phone Addiction",
            "reason": "Strong hook.",
            "start_seconds": 10.0,
            "end_seconds": 40.0,
            "layout_mode": "fill",
            "hook_enabled": True,
            "hook_text": "Stop scrolling before bed",
            "hook_style": "highlight",
            "hook_y": 0.18,
            "hook_scale": 1.15,
            "caption_enabled": True,
            "caption_preset": "Neon Cyan Pop",
            "caption_position_y": 0.65,
            "caption_scale": 1.2,
        },
    )
    assert patch_resp.status_code == 200, patch_resp.text
    pbody = patch_resp.json()
    assert pbody["instant_saved"] is True
    assert pbody["rerendered"] is False
    assert pbody["clip"]["render_dirty"] is True
    assert pbody["clip"]["hook_text"] == "Stop scrolling before bed"
    assert pbody["clip"]["hook_style"] == "highlight"
    assert pbody["clip"]["caption_preset"] == "Neon Cyan Pop"
    assert pbody["clip"]["caption_position_y"] == 0.65

    # 3. Export bakes the new hook banner + restyled/repositioned captions cleanly on demand
    exp_resp = client.post("/api/clips/hook_demo_123/1/export")
    assert exp_resp.status_code == 200, exp_resp.text
    assert exp_resp.json()["baked"] is True
    assert exp_resp.json()["clip"]["render_dirty"] is False


def test_fastapi_thumbnail_studio_frame_picker_and_1080x1920_cover(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify frame-picker ?t= endpoint, 1080x1920 styled JPG thumbnail generation, and Pro gating."""
    import json
    import subprocess
    from fastapi.testclient import TestClient

    import desktop
    import server

    hw = config.detect_hardware()
    assert hw.ffmpeg_path is not None

    fake_out = tmp_path / "output"
    fake_temp = tmp_path / "temp"
    slug_dir = fake_out / "thumb_demo_456"
    ws_dir = slug_dir / ".workspace" / "clip_01"
    ws_dir.mkdir(parents=True)

    raw_clip = ws_dir / "raw_clip.mp4"
    out_mp4 = slug_dir / "01_thumb_clip.mp4"
    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1280x720:rate=30:duration=4",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            str(raw_clip),
        ],
        check=True,
    )
    out_mp4.write_bytes(raw_clip.read_bytes())

    manifest = {
        "video_title": "Thumbnail Demo",
        "video_url": "https://www.youtube.com/watch?v=456",
        "video_duration": 120.0,
        "caption_preset": config.DEFAULT_CAPTION_PRESET,
        "whisper_model": "base",
        "clips": [
            {
                "index": 1,
                "clip_title": "Thumb Clip",
                "hook_text": "Why doomscrolling is an addiction",
                "start_seconds": 0.0,
                "end_seconds": 4.0,
                "virality_score": 9,
                "reason": "Punchy hook.",
                "file_path": str(out_mp4),
                "word_count": 5,
                "encoder_used": "libx264",
                "whisper_device_used": "cpu",
                "layout_mode": "fill",
            }
        ],
    }
    (slug_dir / "clips_metadata.json").write_text(json.dumps(manifest), encoding="utf-8")

    monkeypatch.setattr(server, "OUTPUT_DIR", fake_out)
    monkeypatch.setattr(server, "TEMP_DIR", fake_temp)
    monkeypatch.setattr(desktop, "OUTPUT_DIR", fake_out)

    client = TestClient(server.app)

    # 1. Pick a specific filmstrip frame at t=2.4s resized to 180px
    frame_resp = client.get("/api/clips/thumb_demo_456/1/frame?t=2.4&thumb_w=180")
    assert frame_resp.status_code == 200
    assert frame_resp.headers["content-type"].startswith("image/jpeg")
    assert len(frame_resp.content) > 500

    # 2. Generate styled 1080x1920 cover thumbnail with headline overlay + vibrancy boost
    gen_resp = client.post(
        "/api/clips/thumb_demo_456/1/thumbnail",
        json={
            "timestamp_seconds": 2.4,
            "text_enabled": True,
            "text": "Why doomscrolling is an addiction",
            "style": "highlight",
            "text_y": 0.22,
            "text_scale": 1.2,
            "enhance_vibrancy": True,
            "layout_mode": "fill",
        },
    )
    assert gen_resp.status_code == 200, gen_resp.text
    gbody = gen_resp.json()
    thumb_name = gbody["thumbnail_filename"]
    assert thumb_name and thumb_name.endswith("_thumb.jpg")
    thumb_path = slug_dir / thumb_name
    assert thumb_path.is_file()

    # Probe exact output dimensions (1080x1920)
    thumb_info = renderer.probe_video(thumb_path)
    assert thumb_info.width == 1080 and thumb_info.height == 1920

    # 3. Serve & download endpoints return JPEG
    serve_resp = client.get(gbody["thumbnail_url"])
    assert serve_resp.status_code == 200
    assert serve_resp.headers["content-type"].startswith("image/jpeg")

    dl_resp = client.get(gbody["thumbnail_download_url"])
    assert dl_resp.status_code == 200
    assert dl_resp.headers["content-type"].startswith("image/jpeg")

    # 4. Native DesktopBridge.save_thumbnail copies the generated JPG
    dest_jpg = tmp_path / "saved_cover.jpg"

    class FakeWin:
        def create_file_dialog(self, *_args, **_kwargs):
            return (str(dest_jpg),)

    bridge = desktop.DesktopBridge()
    bridge._window = FakeWin()
    save_res = bridge.save_thumbnail("thumb_demo_456", thumb_name)
    assert save_res["saved"] is True
    assert dest_jpg.is_file() and dest_jpg.stat().st_size > 10_000

    # 5. Free-tier gating rejects Thumbnail Studio with 403
    monkeypatch.setenv("CLIPDOT_TIER", "free")
    free_resp = client.post(
        "/api/clips/thumb_demo_456/1/thumbnail",
        json={"timestamp_seconds": 1.0, "text_enabled": False},
    )
    assert free_resp.status_code == 403


def test_fastapi_timeline_insert_before_after_instant_save_and_stitched_export(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify uploading a local intro clip, instant zero-render timeline save, and 1080x1920 stitched export."""
    import json
    import subprocess
    from fastapi.testclient import TestClient

    import server

    hw = config.detect_hardware()
    assert hw.ffmpeg_path is not None

    fake_out = tmp_path / "output"
    fake_temp = tmp_path / "temp"
    slug_dir = fake_out / "capcut_demo_789"
    ws_dir = slug_dir / ".workspace" / "clip_01"
    ws_dir.mkdir(parents=True)

    raw_clip = ws_dir / "raw_clip.mp4"
    out_mp4 = slug_dir / "01_main_short.mp4"
    intro_src = tmp_path / "intro_broll_silent.mp4"

    # Main 2s clip WITH audio
    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1280x720:rate=30:duration=3",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=3",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(raw_clip),
        ],
        check=True,
    )
    out_mp4.write_bytes(raw_clip.read_bytes())

    # Silent 2s intro clip WITHOUT audio (tests automatic anullsrc audio synthesis during stitch!)
    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=crimson:s=720x1280:r=30:d=2",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            str(intro_src),
        ],
        check=True,
    )

    (ws_dir / "words.json").write_text(
        json.dumps([{"word": "Main", "start": 0.2, "end": 0.8}, {"word": "Clip!", "start": 0.85, "end": 1.5}]),
        encoding="utf-8",
    )
    manifest = {
        "video_title": "CapCut Timeline Demo",
        "video_url": "https://www.youtube.com/watch?v=789",
        "video_duration": 60.0,
        "caption_preset": config.DEFAULT_CAPTION_PRESET,
        "whisper_model": "base",
        "clips": [
            {
                "index": 1,
                "clip_title": "Main Short",
                "hook_text": "Watch this intro stitch",
                "start_seconds": 0.0,
                "end_seconds": 3.0,
                "virality_score": 9,
                "reason": "Clean stitch test.",
                "file_path": str(out_mp4),
                "word_count": 2,
                "encoder_used": "libx264",
                "whisper_device_used": "cpu",
                "layout_mode": "fill",
            }
        ],
    }
    (slug_dir / "clips_metadata.json").write_text(json.dumps(manifest), encoding="utf-8")

    monkeypatch.setattr(server, "OUTPUT_DIR", fake_out)
    monkeypatch.setattr(server, "TEMP_DIR", fake_temp)

    def _forbidden(*_args, **_kwargs):
        raise AssertionError("Should never re-run Whisper when inserting before/after clips!")

    monkeypatch.setattr(server, "transcribe_clip_words", _forbidden)

    client = TestClient(server.app)

    # 1. Upload local intro clip attachment (<100ms, zero re-render)
    up_resp = client.post(
        "/api/clips/capcut_demo_789/1/attachments",
        files={"file": ("intro_hook.mp4", intro_src.read_bytes(), "video/mp4")},
    )
    assert up_resp.status_code == 200, up_resp.text
    att_seg = up_resp.json()["segment"]
    assert att_seg["kind"] == "attachment"
    assert 1.8 <= att_seg["duration"] <= 2.3
    assert att_seg["media_url"].startswith("/api/clips/capcut_demo_789/1/attachments/")

    # Stream attachment back cleanly
    stream_resp = client.get(att_seg["media_url"])
    assert stream_resp.status_code == 200
    assert stream_resp.headers["content-type"].startswith("video/mp4")

    # 2. Save timeline with Intro BEFORE Main -> INSTANT ZERO-RENDER SAVE!
    patch_resp = client.patch(
        "/api/clips/capcut_demo_789/1",
        json={
            "clip_title": "Main Short",
            "reason": "Clean stitch test.",
            "start_seconds": 0.0,
            "end_seconds": 3.0,
            "layout_mode": "fill",
            "timeline_segments": [
                {
                    "id": att_seg["id"],
                    "kind": "attachment",
                    "label": "Intro Hook",
                    "source_filename": att_seg["source_filename"],
                    "duration": att_seg["duration"],
                    "trim_start": 0.0,
                    "trim_end": 1.5,
                    "fit_mode": "cover",
                    "muted": False,
                },
                {
                    "id": "main",
                    "kind": "main",
                    "label": "Main Short",
                    "duration": 3.0,
                    "trim_start": 0.0,
                    "trim_end": 3.0,
                    "fit_mode": "cover",
                    "muted": False,
                },
            ],
        },
    )
    assert patch_resp.status_code == 200, patch_resp.text
    pbody = patch_resp.json()
    assert pbody["instant_saved"] is True
    assert pbody["rerendered"] is False
    assert pbody["clip"]["render_dirty"] is True
    assert pbody["clip"]["inserted_clip_count"] == 1
    assert 4.3 <= pbody["clip"]["total_timeline_duration"] <= 4.7

    # Verify .ass time_offset shifts captions cleanly past the 1.5s intro
    shifted_ass = subtitles.build_ass_content(
        words=[transcriber.WordTimestamp("Hello", 0.2, 0.8)],
        hook_enabled=True,
        hook_text="Watch this intro stitch",
        clip_duration=3.0,
        time_offset=1.5,
    )
    assert "Dialogue: 1,0:00:01.50,0:00:04.50," in shifted_ass
    assert "Dialogue: 0,0:00:01.70," in shifted_ass

    # 3. Export MP4 stitches Intro (1.5s silent) + Main (3.0s with audio & captions) -> ~4.5s 1080x1920 MP4!
    exp_resp = client.post("/api/clips/capcut_demo_789/1/export")
    assert exp_resp.status_code == 200, exp_resp.text
    ebody = exp_resp.json()
    assert ebody["baked"] is True
    assert ebody["clip"]["render_dirty"] is False

    stitched_info = renderer.probe_video(Path(ebody["clip"]["file_path"]))
    assert stitched_info.width == 1080 and stitched_info.height == 1920
    assert 4.1 <= stitched_info.duration <= 5.0

    # 4. Free-tier gating blocks attachment upload with 403
    monkeypatch.setenv("CLIPDOT_TIER", "free")
    free_up = client.post(
        "/api/clips/capcut_demo_789/1/attachments",
        files={"file": ("intro_hook.mp4", intro_src.read_bytes(), "video/mp4")},
    )
    assert free_up.status_code == 403


def test_fastapi_full_source_video_range_insert_instant_and_export(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify clipping any range from the full original source video saves instantly (zero re-render) and bakes on export."""
    import json
    import subprocess
    from fastapi.testclient import TestClient

    import server

    hw = config.detect_hardware()
    assert hw.ffmpeg_path is not None

    fake_out = tmp_path / "output"
    fake_temp = tmp_path / "temp"
    slug_dir = fake_out / "full_src_demo_555"
    ws_dir = slug_dir / ".workspace" / "clip_01"
    src_cache = fake_temp / "_source_cache" / "full_src_demo_555"
    ws_dir.mkdir(parents=True)
    src_cache.mkdir(parents=True)

    full_source_mp4 = src_cache / "source_video.mp4"
    raw_clip = ws_dir / "raw_clip.mp4"
    out_mp4 = slug_dir / "01_main.mp4"

    # Create a 6s full source video with audio
    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1280x720:rate=30:duration=6",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=6",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(full_source_mp4),
        ],
        check=True,
    )
    # Main 3s raw clip
    renderer.cut_raw_clip(full_source_mp4, raw_clip, 0.0, 3.0)
    out_mp4.write_bytes(raw_clip.read_bytes())
    (ws_dir / "words.json").write_text(
        json.dumps([{"word": "Exhaust", "start": 0.2, "end": 0.9}]),
        encoding="utf-8",
    )

    manifest = {
        "video_title": "Full Source Ferrari Test",
        "video_url": "https://www.youtube.com/watch?v=555",
        "video_duration": 6.0,
        "caption_preset": config.DEFAULT_CAPTION_PRESET,
        "whisper_model": "base",
        "clips": [
            {
                "index": 1,
                "clip_title": "Main Clip",
                "hook_text": "Ferrari Cold Start",
                "start_seconds": 0.0,
                "end_seconds": 3.0,
                "virality_score": 9,
                "reason": "Awesome sound.",
                "file_path": str(out_mp4),
                "word_count": 1,
                "encoder_used": "libx264",
                "whisper_device_used": "cpu",
                "layout_mode": "fill",
            }
        ],
    }
    (slug_dir / "clips_metadata.json").write_text(json.dumps(manifest), encoding="utf-8")

    monkeypatch.setattr(server, "OUTPUT_DIR", fake_out)
    monkeypatch.setattr(server, "TEMP_DIR", fake_temp)
    client = TestClient(server.app)

    # 1. Source status reports cached full video ready immediately
    st = client.get("/api/jobs/full_src_demo_555/source-status")
    assert st.status_code == 200
    assert st.json()["available"] is True
    assert st.json()["source_url"] == "/api/jobs/full_src_demo_555/source-video"

    # 2. Source video & source frame stream cleanly
    v_resp = client.get("/api/jobs/full_src_demo_555/source-video")
    assert v_resp.status_code == 200
    assert v_resp.headers["content-type"].startswith("video/mp4")

    f_resp = client.get("/api/jobs/full_src_demo_555/source-frame?t=3.5&thumb_w=180")
    assert f_resp.status_code == 200
    assert f_resp.headers["content-type"].startswith("image/jpeg")

    # 3. Insert [3.5s -> 5.5s] from full source video AFTER Main Clip -> INSTANT ZERO-RENDER SAVE!
    patch_resp = client.patch(
        "/api/clips/full_src_demo_555/1",
        json={
            "clip_title": "Main Clip",
            "reason": "Awesome sound.",
            "start_seconds": 0.0,
            "end_seconds": 3.0,
            "layout_mode": "fill",
            "timeline_segments": [
                {
                    "id": "main",
                    "kind": "main",
                    "label": "Main Clip",
                    "duration": 3.0,
                    "trim_start": 0.0,
                    "trim_end": 3.0,
                    "fit_mode": "cover",
                    "muted": False,
                },
                {
                    "id": "src_outro_1",
                    "kind": "source_range",
                    "label": "Cold Start Outro",
                    "source_video_slug": "full_src_demo_555",
                    "duration": 6.0,
                    "trim_start": 3.5,
                    "trim_end": 5.5,
                    "fit_mode": "contain",
                    "crop_zoom": 0.25,
                    "crop_x": 0.15,
                    "crop_y": -0.1,
                    "muted": False,
                },
            ],
        },
    )
    assert patch_resp.status_code == 200, patch_resp.text
    pbody = patch_resp.json()
    assert pbody["instant_saved"] is True
    assert pbody["rerendered"] is False
    assert pbody["clip"]["inserted_clip_count"] == 1
    assert abs(pbody["clip"]["timeline_segments"][1]["crop_zoom"] - 0.25) < 0.01
    assert 4.8 <= pbody["clip"]["total_timeline_duration"] <= 5.2

    # 4. Export MP4 stitches Main (3s) + Full Source [3.5s->5.5s] (2s) -> ~5s 1080x1920 MP4!
    exp_resp = client.post("/api/clips/full_src_demo_555/1/export")
    assert exp_resp.status_code == 200, exp_resp.text
    assert exp_resp.json()["baked"] is True
    stitched = renderer.probe_video(Path(exp_resp.json()["clip"]["file_path"]))
    assert stitched.width == 1080 and stitched.height == 1920
    assert 4.5 <= stitched.duration <= 5.5


def test_split_main_delete_cut_transitions_and_caption_remap(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify splitting MAIN into slices, deleting a middle cut, adding a fade transition,
    remapping Whisper words across cuts, saving instantly (zero re-render), and baking via xfade."""
    import json
    import subprocess
    from fastapi.testclient import TestClient

    import server

    # 1. Unit test remap_words_for_timeline + multi-span hook_spans
    raw_words = [
        transcriber.WordTimestamp("First", 0.2, 0.8),
        transcriber.WordTimestamp("CutMe", 2.3, 3.0),
        transcriber.WordTimestamp("After", 3.8, 4.4),
        transcriber.WordTimestamp("End", 4.6, 5.1),
    ]
    remapped = subtitles.remap_words_for_timeline(
        raw_words,
        main_slices=[(0.0, 2.0, 0.0), (3.5, 5.5, 1.6)],
    )
    assert [w.word for w in remapped] == ["First", "After", "End"]
    assert abs(remapped[0].start - 0.2) < 0.01
    assert abs(remapped[1].start - 1.9) < 0.01  # (3.8 - 3.5) + 1.6
    assert abs(remapped[1].end - 2.5) < 0.01
    assert abs(remapped[2].start - 2.7) < 0.01

    # Adjacent overlapping spans merge into 1 seamless Hook Banner; disjoint spans stay separate
    ass_merged = subtitles.build_ass_content(
        words=remapped,
        hook_enabled=True,
        hook_text="Tight Split Cut",
        hook_spans=[(0.0, 2.0), (1.6, 3.6)],
    )
    merged_hook_lines = [ln for ln in ass_merged.splitlines() if ln.startswith("Dialogue: 1,")]
    assert len(merged_hook_lines) == 1
    assert "0:00:00.00,0:00:03.60" in merged_hook_lines[0]
    assert "CUTME" not in ass_merged.upper()

    ass_disjoint = subtitles.build_ass_content(
        words=remapped,
        hook_enabled=True,
        hook_text="Tight Split Cut",
        hook_spans=[(0.0, 2.0), (4.5, 6.5)],
    )
    disjoint_hook_lines = [ln for ln in ass_disjoint.splitlines() if ln.startswith("Dialogue: 1,")]
    assert len(disjoint_hook_lines) == 2
    assert "0:00:00.00,0:00:02.00" in disjoint_hook_lines[0]
    assert "0:00:04.50,0:00:06.50" in disjoint_hook_lines[1]

    # 2. Full API test: split MAIN + delete [2.0 -> 3.5] + 0.4s fade transition -> instant save & xfade export
    hw = config.detect_hardware()
    assert hw.ffmpeg_path is not None

    fake_out = tmp_path / "output"
    fake_temp = tmp_path / "temp"
    slug_dir = fake_out / "split_xfade_999"
    ws_dir = slug_dir / ".workspace" / "clip_01"
    ws_dir.mkdir(parents=True)

    raw_clip = ws_dir / "raw_clip.mp4"
    out_mp4 = slug_dir / "01_split_cut.mp4"

    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1280x720:rate=30:duration=6",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=6",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(raw_clip),
        ],
        check=True,
    )
    out_mp4.write_bytes(raw_clip.read_bytes())
    (ws_dir / "words.json").write_text(
        json.dumps([
            {"word": "First", "start": 0.2, "end": 0.8},
            {"word": "CutMe", "start": 2.3, "end": 3.0},
            {"word": "After", "start": 3.8, "end": 4.4},
        ]),
        encoding="utf-8",
    )

    manifest = {
        "video_title": "Split Transition Test",
        "video_url": "https://www.youtube.com/watch?v=999",
        "video_duration": 6.0,
        "caption_preset": config.DEFAULT_CAPTION_PRESET,
        "whisper_model": "base",
        "clips": [
            {
                "index": 1,
                "clip_title": "Split Cut Demo",
                "hook_text": "Tight Split Cut",
                "start_seconds": 0.0,
                "end_seconds": 6.0,
                "virality_score": 9,
                "reason": "Testing split and xfade.",
                "file_path": str(out_mp4),
                "word_count": 3,
                "encoder_used": "libx264",
                "whisper_device_used": "cpu",
                "layout_mode": "fill",
            }
        ],
    }
    (slug_dir / "clips_metadata.json").write_text(json.dumps(manifest), encoding="utf-8")

    monkeypatch.setattr(server, "OUTPUT_DIR", fake_out)
    monkeypatch.setattr(server, "TEMP_DIR", fake_temp)

    def _forbidden(*_args, **_kwargs):
        raise AssertionError("Should never re-run Whisper on split/transition edits!")

    monkeypatch.setattr(server, "transcribe_clip_words", _forbidden)

    captured_ass: list[str] = []
    real_generate_ass = server.generate_ass_file

    def _spy_generate_ass(*args, **kwargs):
        out_p = real_generate_ass(*args, **kwargs)
        captured_ass.append(out_p.read_text(encoding="utf-8"))
        return out_p

    monkeypatch.setattr(server, "generate_ass_file", _spy_generate_ass)

    client = TestClient(server.app)

    patch_resp = client.patch(
        "/api/clips/split_xfade_999/1",
        json={
            "clip_title": "Split Cut Demo",
            "reason": "Testing split and xfade.",
            "start_seconds": 0.0,
            "end_seconds": 6.0,
            "layout_mode": "fill",
            "timeline_segments": [
                {
                    "id": "main_part1",
                    "kind": "main",
                    "label": "Split Cut Demo (1)",
                    "duration": 6.0,
                    "trim_start": 0.0,
                    "trim_end": 2.0,
                    "fit_mode": "cover",
                    "muted": False,
                    "transition_type": "fade",
                    "transition_duration": 0.4,
                },
                {
                    "id": "main_part2",
                    "kind": "main",
                    "label": "Split Cut Demo (2)",
                    "duration": 6.0,
                    "trim_start": 3.5,
                    "trim_end": 5.5,
                    "fit_mode": "cover",
                    "muted": False,
                    "transition_type": "none",
                    "transition_duration": 0.4,
                },
            ],
        },
    )
    assert patch_resp.status_code == 200, patch_resp.text
    pbody = patch_resp.json()
    assert pbody["instant_saved"] is True
    assert pbody["rerendered"] is False
    assert len(pbody["clip"]["timeline_segments"]) == 2
    assert pbody["clip"]["timeline_segments"][0]["transition_type"] == "fade"
    assert abs(pbody["clip"]["timeline_segments"][0]["transition_duration"] - 0.4) < 0.01
    # 2.0s + 2.0s - 0.4s xfade overlap = 3.6s
    assert 3.4 <= pbody["clip"]["total_timeline_duration"] <= 3.8

    # 3. Export MP4 renders 1080x1920 with xfade + acrossfade + remapped captions!
    exp_resp = client.post("/api/clips/split_xfade_999/1/export")
    assert exp_resp.status_code == 200, exp_resp.text
    ebody = exp_resp.json()
    assert ebody["baked"] is True
    assert ebody["clip"]["render_dirty"] is False

    baked_info = renderer.probe_video(Path(ebody["clip"]["file_path"]))
    assert baked_info.width == 1080 and baked_info.height == 1920
    assert 3.2 <= baked_info.duration <= 4.1

    # Verify deleted middle word "CutMe" was dropped from baked .ass subtitles
    assert len(captured_ass) == 1
    ass_text = captured_ass[0]
    assert "FIRST" in ass_text.upper()
    assert "AFTER" in ass_text.upper()
    assert "CUTME" not in ass_text.upper()
    # Verify overlapping hook spans merged cleanly into a single continuous banner (no double-draw)
    baked_hook_lines = [ln for ln in ass_text.splitlines() if ln.startswith("Dialogue: 1,")]
    assert len(baked_hook_lines) == 1
    assert "0:00:00.00,0:00:03.60" in baked_hook_lines[0]


def test_timed_hook_banners_and_custom_caption_blocks_instant_and_export(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify multiple timed Hook Banners + editable/draggable/removable Caption Blocks save instantly
    (zero re-render) and bake accurately into single-pass .ass & 1080x1920 MP4."""
    import json
    import subprocess
    from fastapi.testclient import TestClient

    import server

    hw = config.detect_hardware()
    assert hw.ffmpeg_path is not None

    fake_out = tmp_path / "output"
    fake_temp = tmp_path / "temp"
    slug_dir = fake_out / "timed_overlays_777"
    ws_dir = slug_dir / ".workspace" / "clip_01"
    ws_dir.mkdir(parents=True)

    raw_clip = ws_dir / "raw_clip.mp4"
    out_mp4 = slug_dir / "01_timed_overlays.mp4"

    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1280x720:rate=30:duration=4",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=4",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(raw_clip),
        ],
        check=True,
    )
    out_mp4.write_bytes(raw_clip.read_bytes())
    (ws_dir / "words.json").write_text(
        json.dumps([
            {"word": "Original", "start": 0.2, "end": 0.8},
            {"word": "Removed", "start": 1.2, "end": 1.8},
        ]),
        encoding="utf-8",
    )

    manifest = {
        "video_title": "Timed Overlays Demo",
        "video_url": "https://www.youtube.com/watch?v=777",
        "video_duration": 4.0,
        "caption_preset": config.DEFAULT_CAPTION_PRESET,
        "whisper_model": "base",
        "clips": [
            {
                "index": 1,
                "clip_title": "Timed Overlay Short",
                "start_seconds": 0.0,
                "end_seconds": 4.0,
                "virality_score": 9,
                "reason": "Multi-banner + custom captions test.",
                "file_path": str(out_mp4),
                "word_count": 2,
                "encoder_used": "libx264",
                "whisper_device_used": "cpu",
                "layout_mode": "fill",
            }
        ],
    }
    (slug_dir / "clips_metadata.json").write_text(json.dumps(manifest), encoding="utf-8")

    monkeypatch.setattr(server, "OUTPUT_DIR", fake_out)
    monkeypatch.setattr(server, "TEMP_DIR", fake_temp)

    captured_ass: list[str] = []
    real_generate_ass = server.generate_ass_file

    def _spy_generate_ass(*args, **kwargs):
        out_p = real_generate_ass(*args, **kwargs)
        captured_ass.append(out_p.read_text(encoding="utf-8"))
        return out_p

    monkeypatch.setattr(server, "generate_ass_file", _spy_generate_ass)

    client = TestClient(server.app)

    # 1. Save 2 separate timed Hook Banners + 2 custom Caption Blocks -> INSTANT ZERO-RENDER SAVE!
    patch_resp = client.patch(
        "/api/clips/timed_overlays_777/1",
        json={
            "clip_title": "Timed Overlay Short",
            "reason": "Multi-banner + custom captions test.",
            "start_seconds": 0.0,
            "end_seconds": 4.0,
            "layout_mode": "fill",
            "hook_items": [
                {
                    "id": "h1",
                    "text": "WAIT FOR IT",
                    "start_seconds": 0.0,
                    "end_seconds": 1.5,
                    "style": "highlight",
                    "y": 0.16,
                    "scale": 1.15,
                },
                {
                    "id": "h2",
                    "text": "COLD START REVEAL",
                    "start_seconds": 2.2,
                    "end_seconds": 3.8,
                    "style": "dark",
                    "y": 0.72,
                    "scale": 1.0,
                },
            ],
            "caption_items": [
                {
                    "id": "c1",
                    "text": "Custom Intro Line",
                    "start_seconds": 0.3,
                    "end_seconds": 1.4,
                    "y": 0.80,
                    "scale": 1.1,
                },
                {
                    "id": "c2",
                    "text": "Exhaust Sounds Insane",
                    "start_seconds": 2.4,
                    "end_seconds": 3.6,
                    "y": 0.55,
                    "scale": 1.0,
                },
            ],
        },
    )
    assert patch_resp.status_code == 200, patch_resp.text
    pbody = patch_resp.json()
    assert pbody["instant_saved"] is True
    assert pbody["rerendered"] is False
    assert len(pbody["clip"]["hook_items"]) == 2
    assert len(pbody["clip"]["caption_items"]) == 2

    # 2. Export MP4 bakes both distinct Hook Banners (with their exact styles & Y coords) and custom captions
    exp_resp = client.post("/api/clips/timed_overlays_777/1/export")
    assert exp_resp.status_code == 200, exp_resp.text
    assert exp_resp.json()["baked"] is True
    assert len(captured_ass) == 1
    ass_text = captured_ass[0]
    assert "Dialogue: 1,0:00:00.00,0:00:01.50,Hook_highlight," in ass_text
    assert "WAIT FOR IT" in ass_text
    assert "Dialogue: 1,0:00:02.20,0:00:03.80,Hook_dark," in ass_text
    assert "COLD START REVEAL" in ass_text
    assert "CUSTOM" in ass_text.upper()
    assert "EXHAUST" in ass_text.upper()
    assert "REMOVED" not in ass_text.upper()

    baked = renderer.probe_video(Path(exp_resp.json()["clip"]["file_path"]))
    assert baked.width == 1080 and baked.height == 1920

    # 3. Reset captions back to Whisper auto-sync via clear_caption_items=True
    reset_resp = client.patch(
        "/api/clips/timed_overlays_777/1",
        json={
            "clip_title": "Timed Overlay Short",
            "reason": "Multi-banner + custom captions test.",
            "start_seconds": 0.0,
            "end_seconds": 4.0,
            "layout_mode": "fill",
            "clear_caption_items": True,
        },
    )
    assert reset_resp.status_code == 200, reset_resp.text
    assert reset_resp.json()["clip"]["caption_items"] is None


def test_external_music_upload_instant_save_and_unrestricted_wide_zoom_export(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify uploading external music, unrestricted wide zoom-out (0.22x), instant zero-render save,
    and FFmpeg audio mixing + 1080x1920 export."""
    import json
    import subprocess
    from fastapi.testclient import TestClient

    import server

    hw = config.detect_hardware()
    assert hw.ffmpeg_path is not None

    fake_out = tmp_path / "output"
    fake_temp = tmp_path / "temp"
    slug_dir = fake_out / "music_zoom_888"
    ws_dir = slug_dir / ".workspace" / "clip_01"
    ws_dir.mkdir(parents=True)

    raw_clip = ws_dir / "raw_clip.mp4"
    out_mp4 = slug_dir / "01_music_zoom.mp4"
    music_wav = tmp_path / "lofi_beat.wav"

    # 3s 16:9 video with voice-like sine tone
    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1280x720:rate=30:duration=3",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=3",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(raw_clip),
        ],
        check=True,
    )
    out_mp4.write_bytes(raw_clip.read_bytes())

    # 5s external music track (.wav)
    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=220:duration=5",
            str(music_wav),
        ],
        check=True,
    )

    manifest = {
        "video_title": "Music & Zoom Test",
        "video_url": "https://www.youtube.com/watch?v=888",
        "video_duration": 3.0,
        "caption_preset": config.DEFAULT_CAPTION_PRESET,
        "whisper_model": "base",
        "clips": [
            {
                "index": 1,
                "clip_title": "Wide Zoom + Music",
                "start_seconds": 0.0,
                "end_seconds": 3.0,
                "virality_score": 9,
                "reason": "Testing zoom-out & music mixing.",
                "file_path": str(out_mp4),
                "word_count": 0,
                "encoder_used": "libx264",
                "whisper_device_used": "cpu",
                "layout_mode": "wide",
            }
        ],
    }
    (slug_dir / "clips_metadata.json").write_text(json.dumps(manifest), encoding="utf-8")

    monkeypatch.setattr(server, "OUTPUT_DIR", fake_out)
    monkeypatch.setattr(server, "TEMP_DIR", fake_temp)
    client = TestClient(server.app)

    # 1. Upload external music track -> instant, zero re-render
    up_resp = client.post(
        "/api/clips/music_zoom_888/1/audio",
        files={"file": ("lofi_beat.wav", music_wav.read_bytes(), "audio/wav")},
    )
    assert up_resp.status_code == 200, up_resp.text
    aud = up_resp.json()["audio"]
    assert 4.7 <= aud["duration"] <= 5.3
    assert aud["media_url"].startswith("/api/clips/music_zoom_888/1/audio/")

    # Stream audio track back cleanly
    stream_resp = client.get(aud["media_url"])
    assert stream_resp.status_code == 200
    assert stream_resp.headers["content-type"].startswith("audio/")

    # 2. Save unrestricted zoom-out (0.22x, well below 0.56x) + external music -> INSTANT ZERO-RENDER SAVE!
    patch_resp = client.patch(
        "/api/clips/music_zoom_888/1",
        json={
            "clip_title": "Wide Zoom + Music",
            "reason": "Testing zoom-out & music mixing.",
            "start_seconds": 0.0,
            "end_seconds": 3.0,
            "layout_mode": "wide",
            "crop_zoom": 0.22,
            "crop_x": 0.0,
            "crop_y": 0.0,
            "audio_items": [
                {
                    "id": aud["id"],
                    "label": "LoFi Beat",
                    "source_filename": aud["source_filename"],
                    "duration": aud["duration"],
                    "start_seconds": 0.2,
                    "end_seconds": 2.8,
                    "trim_start": 1.0,
                    "volume": 0.32,
                    "fade_in": 0.3,
                    "fade_out": 0.4,
                    "muted": False,
                }
            ],
        },
    )
    assert patch_resp.status_code == 200, patch_resp.text
    pbody = patch_resp.json()
    assert pbody["instant_saved"] is True
    assert pbody["rerendered"] is False
    assert abs(pbody["clip"]["crop_zoom"] - 0.22) < 0.01
    assert len(pbody["clip"]["audio_items"]) == 1
    assert pbody["clip"]["audio_items"][0]["media_url"].startswith("/api/clips/music_zoom_888/1/audio/")

    # 3. Export MP4 renders 1080x1920 wide zoomed-out card + mixed external music audio!
    exp_resp = client.post("/api/clips/music_zoom_888/1/export")
    assert exp_resp.status_code == 200, exp_resp.text
    assert exp_resp.json()["baked"] is True
    baked_path = Path(exp_resp.json()["clip"]["file_path"])
    baked = renderer.probe_video(baked_path)
    assert baked.width == 1080 and baked.height == 1920
    assert renderer.has_audio_stream(baked_path) is True
    assert 2.6 <= baked.duration <= 3.5

    # 4. Thumbnail generation also supports 0.22x zoom-out cleanly
    thumb_resp = client.post(
        "/api/clips/music_zoom_888/1/thumbnail",
        json={"timestamp_seconds": 1.0, "text_enabled": False, "layout_mode": "wide", "crop_zoom": 0.22},
    )
    assert thumb_resp.status_code == 200, thumb_resp.text


def test_render_stitched_mixed_hard_cut_then_xfade_timebase_regression(tmp_path: Path) -> None:
    """Regression test: mixing hard cuts (concat=n=2, which outputs 1/1000000 timebase) followed by
    an xfade transition (requiring 1/30 timebase) followed by another hard cut must render cleanly."""
    import subprocess

    hw = config.detect_hardware()
    assert hw.ffmpeg_path is not None

    src_mp4 = tmp_path / "src_6s.mp4"
    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1280x720:rate=30:duration=6",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=6",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(src_mp4),
        ],
        check=True,
    )

    out_mp4 = tmp_path / "mixed_4cut.mp4"
    specs = [
        renderer.TimelineSegmentSpec(path=src_mp4, kind="main", trim_start=0.0, trim_end=1.5, transition_type="none"),
        renderer.TimelineSegmentSpec(
            path=src_mp4, kind="inserted", trim_start=1.5, trim_end=3.0, fit_mode="contain", crop_zoom=0.4, transition_type="none"
        ),
        renderer.TimelineSegmentSpec(
            path=src_mp4, kind="inserted", trim_start=3.0, trim_end=4.5, fit_mode="contain", crop_zoom=0.4, transition_type="fade", transition_duration=0.3
        ),
        renderer.TimelineSegmentSpec(path=src_mp4, kind="main", trim_start=4.5, trim_end=6.0, transition_type="none"),
    ]
    rendered, _enc = renderer.render_stitched_clip(
        segments=specs,
        output_path=out_mp4,
        layout_mode="wide",
        crop_zoom=0.4,
    )
    assert rendered.is_file()
    info = renderer.probe_video(rendered)
    assert info.width == 1080 and info.height == 1920
    # 1.5 + 1.5 + 1.5 + 1.5 - 0.3 fade = 5.7s
    assert 5.3 <= info.duration <= 6.1


def test_title_rename_per_clip_volume_mute_and_independent_thumbnail_zoom(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify title-only save updates metadata & filename, per-clip volume/mute works on MAIN &
    inserted clips, and thumbnail zoom persists independently of video crop_zoom."""
    import json
    import subprocess
    from fastapi.testclient import TestClient

    import server

    hw = config.detect_hardware()
    assert hw.ffmpeg_path is not None

    fake_out = tmp_path / "output"
    fake_temp = tmp_path / "temp"
    slug_dir = fake_out / "title_vol_thumb_321"
    ws_dir = slug_dir / ".workspace" / "clip_01"
    ws_dir.mkdir(parents=True)

    raw_clip = ws_dir / "raw_clip.mp4"
    out_mp4 = slug_dir / "01_old_title.mp4"

    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1280x720:rate=30:duration=3",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=3",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(raw_clip),
        ],
        check=True,
    )
    out_mp4.write_bytes(raw_clip.read_bytes())

    manifest = {
        "video_title": "Title Vol Thumb Test",
        "video_url": "https://www.youtube.com/watch?v=321",
        "video_duration": 3.0,
        "caption_preset": config.DEFAULT_CAPTION_PRESET,
        "whisper_model": "base",
        "clips": [
            {
                "index": 1,
                "clip_title": "Old Title",
                "start_seconds": 0.0,
                "end_seconds": 3.0,
                "virality_score": 8,
                "reason": "Testing title, volume, and thumbnail zoom.",
                "file_path": str(out_mp4),
                "word_count": 0,
                "encoder_used": "libx264",
                "whisper_device_used": "cpu",
                "layout_mode": "fill",
                "crop_zoom": 1.0,
            }
        ],
    }
    (slug_dir / "clips_metadata.json").write_text(json.dumps(manifest), encoding="utf-8")

    monkeypatch.setattr(server, "OUTPUT_DIR", fake_out)
    monkeypatch.setattr(server, "TEMP_DIR", fake_temp)
    client = TestClient(server.app)

    # 1. Title-only save updates clip_title AND renames the MP4 filename on disk cleanly
    t_resp = client.patch(
        "/api/clips/title_vol_thumb_321/1",
        json={
            "clip_title": "Brand New Ferrari Hook",
            "reason": "Testing title, volume, and thumbnail zoom.",
            "start_seconds": 0.0,
            "end_seconds": 3.0,
            "layout_mode": "fill",
        },
    )
    assert t_resp.status_code == 200, t_resp.text
    tbody = t_resp.json()
    assert tbody["clip"]["clip_title"] == "Brand New Ferrari Hook"
    assert tbody["clip"]["filename"] == "01_brand_new_ferrari_hook.mp4"
    assert (slug_dir / "01_brand_new_ferrari_hook.mp4").is_file()

    # 2. Independent thumbnail zoom (0.28x) persists without altering video's crop_zoom (1.0x)
    th_resp = client.post(
        "/api/clips/title_vol_thumb_321/1/thumbnail",
        json={
            "timestamp_seconds": 1.0,
            "text_enabled": False,
            "layout_mode": "wide",
            "crop_zoom": 0.28,
            "crop_x": 0.1,
            "crop_y": -0.2,
        },
    )
    assert th_resp.status_code == 200, th_resp.text
    th_clip = th_resp.json()["clip"]
    assert abs(th_clip["thumbnail_zoom"] - 0.28) < 0.01
    assert abs(th_clip["crop_zoom"] - 1.0) < 0.01

    # 3. Per-clip volume (0.35) & mute on split MAIN slices -> instant save + clean export
    v_resp = client.patch(
        "/api/clips/title_vol_thumb_321/1",
        json={
            "clip_title": "Brand New Ferrari Hook",
            "reason": "Testing title, volume, and thumbnail zoom.",
            "start_seconds": 0.0,
            "end_seconds": 3.0,
            "layout_mode": "fill",
            "timeline_segments": [
                {
                    "id": "main_1",
                    "kind": "main",
                    "label": "Part 1",
                    "duration": 3.0,
                    "trim_start": 0.0,
                    "trim_end": 1.5,
                    "fit_mode": "cover",
                    "muted": True,
                    "volume": 0.0,
                },
                {
                    "id": "main_2",
                    "kind": "main",
                    "label": "Part 2",
                    "duration": 3.0,
                    "trim_start": 1.5,
                    "trim_end": 3.0,
                    "fit_mode": "cover",
                    "muted": False,
                    "volume": 0.35,
                },
            ],
        },
    )
    assert v_resp.status_code == 200, v_resp.text
    vbody = v_resp.json()
    assert vbody["instant_saved"] is True
    assert vbody["clip"]["timeline_segments"][0]["muted"] is True
    assert abs(vbody["clip"]["timeline_segments"][1]["volume"] - 0.35) < 0.01

    exp_resp = client.post("/api/clips/title_vol_thumb_321/1/export")
    assert exp_resp.status_code == 200, exp_resp.text
    assert exp_resp.json()["baked"] is True
    baked = renderer.probe_video(Path(exp_resp.json()["clip"]["file_path"]))
    assert baked.width == 1080 and baked.height == 1920


def test_numpy_zncc_tracker_follows_moving_object() -> None:
    """Lightweight pure-NumPy ZNCC tracker follows a moving textured object accurately."""
    import numpy as np

    from src import tracker

    h, w, n = 240, 160, 12
    rng = np.random.default_rng(42)
    frames = np.full((n, h, w), 35, dtype=np.uint8)
    # Build a distinct textured 28x24 patch (e.g., license plate / logo)
    patch = rng.integers(140, 250, size=(24, 28), dtype=np.uint8)
    patch[8:16, 6:22] = 20

    true_xs: list[float] = []
    true_ys: list[float] = []
    for i in range(n):
        cx = 44 + i * 5
        cy = 60 + i * 7
        true_xs.append(cx / w)
        true_ys.append(cy / h)
        frames[i, cy - 12 : cy + 12, cx - 14 : cx + 14] = patch

    timestamps = [i * 0.2 for i in range(n)]
    kfs, conf = tracker.track_region_in_frames(
        frames=frames,
        timestamps=timestamps,
        anchor_index=0,
        init_x=true_xs[0],
        init_y=true_ys[0],
        init_w=28 / w,
        init_h=24 / h,
    )
    assert len(kfs) >= 2
    assert conf >= 0.75

    # Verify interpolated end position matches actual moving object within 3%
    spec = tracker.ShapeTrackSpec(
        id="s1",
        start_seconds=0.0,
        end_seconds=timestamps[-1],
        keyframes=tuple(kfs),
    )
    end_pos = tracker.interpolate_shape_at_time(spec, timestamps[-1])
    assert end_pos is not None
    assert abs(end_pos[0] - true_xs[-1]) < 0.03
    assert abs(end_pos[1] - true_ys[-1]) < 0.03


def test_fastapi_shape_tracking_instant_save_and_export(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Shapes with changeable colors, keyframes, and object tracking save instantly and export cleanly."""
    import json
    import subprocess
    from fastapi.testclient import TestClient
    import server

    hw = config.detect_hardware()
    if not hw.ffmpeg_available:
        pytest.skip("FFmpeg not installed")

    fake_out = tmp_path / "output"
    fake_temp = tmp_path / "temp"
    slug_dir = fake_out / "shape_track_demo_555"
    ws_dir = slug_dir / ".workspace" / "clip_01"
    ws_dir.mkdir(parents=True)
    fake_temp.mkdir(parents=True)

    raw_clip = ws_dir / "raw_clip.mp4"
    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc=duration=2.5:size=640x360:rate=30",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=2.5",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(raw_clip),
        ],
        check=True,
        capture_output=True,
    )
    out_mp4 = slug_dir / "01_shape_demo.mp4"
    out_mp4.write_bytes(raw_clip.read_bytes())
    (ws_dir / "words.json").write_text(
        json.dumps([{"word": "Track", "start": 0.2, "end": 0.9, "probability": 0.99}]),
        encoding="utf-8",
    )

    manifest = {
        "video_title": "Shape Demo",
        "video_url": "https://www.youtube.com/watch?v=shape555",
        "video_duration": 20.0,
        "caption_preset": "Clean Bold White",
        "whisper_model": "base",
        "clips": [
            {
                "index": 1,
                "clip_title": "Shape Demo",
                "start_seconds": 0.0,
                "end_seconds": 2.5,
                "virality_score": 9,
                "reason": "Shape tracking test.",
                "file_path": str(out_mp4),
                "word_count": 1,
                "encoder_used": "libx264",
                "whisper_device_used": "cpu",
                "layout_mode": "fill",
                "crop_zoom": 1.0,
            }
        ],
    }
    (slug_dir / "clips_metadata.json").write_text(json.dumps(manifest), encoding="utf-8")

    monkeypatch.setattr(server, "OUTPUT_DIR", fake_out)
    monkeypatch.setattr(server, "TEMP_DIR", fake_temp)
    client = TestClient(server.app)

    # 1. Run lightweight object tracker on the clip
    tr_resp = client.post(
        "/api/clips/shape_track_demo_555/1/track-shape",
        json={
            "anchor_time": 0.2,
            "start_seconds": 0.0,
            "end_seconds": 2.5,
            "x": 0.5,
            "y": 0.5,
            "width": 0.24,
            "height": 0.14,
            "segment_kind": "main",
            "segment_trim_start": 0.0,
            "segment_trim_end": 2.5,
            "segment_timeline_start": 0.0,
            "segment_timeline_end": 2.5,
            "layout_mode": "fill",
            "crop_zoom": 1.0,
        },
    )
    assert tr_resp.status_code == 200, tr_resp.text
    tr_data = tr_resp.json()
    assert len(tr_data["keyframes"]) >= 2
    assert tr_data["sampled_frames"] >= 4

    # 2. Save colored rounded shape with tracked keyframes -> INSTANT ZERO-RENDER SAVE!
    patch_resp = client.patch(
        "/api/clips/shape_track_demo_555/1",
        json={
            "clip_title": "Shape Demo",
            "reason": "Shape tracking test.",
            "start_seconds": 0.0,
            "end_seconds": 2.5,
            "layout_mode": "fill",
            "shape_items": [
                {
                    "id": "shape_plate",
                    "label": "Plate Mask",
                    "shape": "rounded",
                    "start_seconds": 0.0,
                    "end_seconds": 2.5,
                    "x": 0.5,
                    "y": 0.5,
                    "width": 0.24,
                    "height": 0.14,
                    "color": "#EF4444",
                    "opacity": 0.9,
                    "border_color": "#FFFFFF",
                    "border_width": 2,
                    "corner_radius": 0.2,
                    "keyframes": tr_data["keyframes"],
                }
            ],
        },
    )
    assert patch_resp.status_code == 200, patch_resp.text
    pbody = patch_resp.json()
    assert pbody["instant_saved"] is True
    assert pbody["rerendered"] is False
    assert pbody["clip"]["shape_items"][0]["color"] == "#EF4444"
    assert len(pbody["clip"]["shape_items"][0]["keyframes"]) == len(tr_data["keyframes"])

    # 3. Export MP4 bakes the animated keyframed shape cleanly into 1080x1920 MP4
    exp_resp = client.post("/api/clips/shape_track_demo_555/1/export")
    assert exp_resp.status_code == 200, exp_resp.text
    assert exp_resp.json()["baked"] is True
    baked = renderer.probe_video(Path(exp_resp.json()["clip"]["file_path"]))
    assert baked.width == 1080 and baked.height == 1920

    # 4. Free tier gates shape tracking cleanly with 403
    monkeypatch.setenv("CLIPDOT_TIER", "free")
    free_tr = client.post(
        "/api/clips/shape_track_demo_555/1/track-shape",
        json={
            "anchor_time": 0.2,
            "start_seconds": 0.0,
            "end_seconds": 2.0,
            "x": 0.5,
            "y": 0.5,
            "width": 0.2,
            "height": 0.12,
        },
    )
    assert free_tr.status_code == 403


def test_fastapi_local_video_upload_inspect_and_end_to_end_clipping(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Local video upload, zero-copy inspect, end-to-end clipping, and Pro tier gating."""
    import subprocess
    import time
    from fastapi.testclient import TestClient
    import server

    hw = config.detect_hardware()
    if not hw.ffmpeg_available:
        pytest.skip("FFmpeg not installed")

    fake_out = tmp_path / "output"
    fake_temp = tmp_path / "temp"
    fake_out.mkdir(parents=True)
    fake_temp.mkdir(parents=True)

    # Create a real 18s local video + matching sidecar .srt
    sample_mp4 = tmp_path / "my_stream_highlight.mp4"
    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc=duration=18:size=640x360:rate=30",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=18",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(sample_mp4),
        ],
        check=True,
        capture_output=True,
    )
    sample_srt = tmp_path / "my_stream_highlight.srt"
    sample_srt.write_text(
        "1\n00:00:00,500 --> 00:00:06,000\nNever believe what just happened in this insane play!\n\n"
        "2\n00:00:06,500 --> 00:00:15,500\nHere is the exact secret tip that won the entire match.\n",
        encoding="utf-8",
    )

    monkeypatch.setattr(server, "OUTPUT_DIR", fake_out)
    monkeypatch.setattr(server, "TEMP_DIR", fake_temp)
    monkeypatch.setattr(
        server,
        "transcribe_clip_words",
        lambda clip_path, model_size="base", cancel_event=None: (
            [transcriber.WordTimestamp("Insane", 0.2, 0.7, 0.99)],
            "cpu",
        ),
    )

    client = TestClient(server.app)

    # 1. Zero-copy inspect detects duration, resolution, and sidecar .srt
    insp = client.post("/api/local-videos/inspect", json={"path": str(sample_mp4)})
    assert insp.status_code == 200, insp.text
    ivid = insp.json()["video"]
    assert ivid["width"] == 640 and ivid["height"] == 360
    assert 17.0 <= ivid["duration"] <= 19.0
    assert ivid["has_sidecar_captions"] is True
    assert ivid["uploaded"] is False

    # 2. Stream-upload endpoint saves file into temp/_source_cache/_uploads cleanly
    up = client.post(
        "/api/local-videos/upload",
        files={"file": ("uploaded_vod.mp4", sample_mp4.read_bytes(), "video/mp4")},
    )
    assert up.status_code == 200, up.text
    uvid = up.json()["video"]
    assert uvid["uploaded"] is True
    assert uvid["filename"] == "uploaded_vod.mp4"
    assert Path(uvid["path"]).is_file()

    # Unsupported extension rejected cleanly
    bad_up = client.post(
        "/api/local-videos/upload",
        files={"file": ("notes.txt", b"hello", "text/plain")},
    )
    assert bad_up.status_code == 400

    # 3. Run full local_file pipeline job (offline AI + sidecar captions -> 1080x1920 clip)
    start_resp = client.post(
        "/api/jobs",
        json={
            "source_type": "local_file",
            "local_file_path": str(sample_mp4),
            "ai_provider": "offline",
            "layout_mode": "fill",
            "clip_count": 1,
            "min_duration": 10,
            "max_duration": 15,
            "auto_clean_temp": True,
        },
    )
    assert start_resp.status_code == 200, start_resp.text
    job_id = start_resp.json()["job_id"]

    deadline = time.monotonic() + 30.0
    while time.monotonic() < deadline:
        job = server._JOBS[job_id]
        if job.status in ("complete", "error", "cancelled"):
            break
        time.sleep(0.15)
    assert server._JOBS[job_id].status == "complete", server._JOBS[job_id].error
    res_job = server._JOBS[job_id].result
    assert res_job is not None and len(res_job["clips"]) == 1
    out_clip = Path(res_job["clips"][0]["file_path"])
    assert out_clip.is_file()
    out_info = renderer.probe_video(out_clip)
    assert out_info.width == 1080 and out_info.height == 1920

    # Full Video source-status works automatically for the local video!
    src_st = client.get(f"/api/jobs/{res_job['video_slug']}/source-status")
    assert src_st.status_code == 200
    assert src_st.json()["available"] is True

    # 4. Free tier blocks local video upload/inspect/job with 403
    monkeypatch.setenv("CLIPDOT_TIER", "free")
    assert client.post("/api/local-videos/inspect", json={"path": str(sample_mp4)}).status_code == 403
    assert (
        client.post(
            "/api/local-videos/upload",
            files={"file": ("x.mp4", b"1234", "video/mp4")},
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/jobs",
            json={
                "source_type": "local_file",
                "local_file_path": str(sample_mp4),
                "ai_provider": "offline",
            },
        ).status_code
        == 403
    )


def test_fastapi_manual_studio_instant_short_video_import_and_export(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Manual Studio imports even a short 2s local clip instantly (<0.5s), edits, and exports cleanly."""
    import subprocess
    from fastapi.testclient import TestClient
    import server

    hw = config.detect_hardware()
    if not hw.ffmpeg_available:
        pytest.skip("FFmpeg not installed")

    fake_out = tmp_path / "output"
    fake_temp = tmp_path / "temp"
    fake_out.mkdir(parents=True)
    fake_temp.mkdir(parents=True)

    # Short 2-second clip (too short for AI clipping -> perfect for Manual Studio!)
    short_mp4 = tmp_path / "quick_broll.mp4"
    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc=duration=2.0:size=640x360:rate=30",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=520:duration=2.0",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(short_mp4),
        ],
        check=True,
        capture_output=True,
    )

    monkeypatch.setattr(server, "OUTPUT_DIR", fake_out)
    monkeypatch.setattr(server, "TEMP_DIR", fake_temp)
    client = TestClient(server.app)

    # 1. Instant import into Manual Studio (no AI, no re-render)
    imp = client.post(
        "/api/manual-studio/import",
        json={
            "local_file_path": str(short_mp4),
            "transcribe_captions": False,
        },
    )
    assert imp.status_code == 200, imp.text
    ibody = imp.json()
    clip = ibody["clip"]
    assert clip["clip_title"] == "quick broll"
    assert clip["render_dirty"] is True
    assert clip["has_raw_workspace"] is True
    assert 1.8 <= clip["end_seconds"] <= 2.3
    # Landscape video defaults cleanly to wide blur so full 16:9 frame is visible immediately
    assert clip["layout_mode"] == "wide"

    # 2. Save instant edit on a short 2.0s clip (verifies relaxed 0.4s minimum duration!)
    patch = client.patch(
        f"/api/clips/{ibody['video_slug']}/1",
        json={
            "clip_title": "Quick B-Roll Edit",
            "reason": "Direct Manual Studio edit",
            "start_seconds": 0.0,
            "end_seconds": clip["end_seconds"],
            "layout_mode": "fill",
            "crop_zoom": 1.15,
        },
    )
    assert patch.status_code == 200, patch.text
    assert patch.json()["instant_saved"] is True

    # 3. Export MP4 produces a valid 1080x1920 vertical video
    exp = client.post(f"/api/clips/{ibody['video_slug']}/1/export")
    assert exp.status_code == 200, exp.text
    assert exp.json()["baked"] is True
    out_info = renderer.probe_video(Path(exp.json()["clip"]["file_path"]))
    assert out_info.width == 1080 and out_info.height == 1920

    # 4. Free tier gates Manual Studio import cleanly with 403
    monkeypatch.setenv("CLIPDOT_TIER", "free")
    assert (
        client.post(
            "/api/manual-studio/import",
            json={"local_file_path": str(short_mp4)},
        ).status_code
        == 403
    )


def test_fastapi_transcribe_added_segment_and_sticky_caption_segment_id(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Added clips (Full Video / Upload / Library) transcribe identically to generated clips and persist segment_id."""
    import json
    import subprocess
    from fastapi.testclient import TestClient
    import server

    hw = config.detect_hardware()
    if not hw.ffmpeg_available:
        pytest.skip("FFmpeg not installed")

    fake_out = tmp_path / "output"
    fake_temp = tmp_path / "temp"
    slug_dir = fake_out / "added_caps_demo_777"
    ws_dir = slug_dir / ".workspace" / "clip_01"
    att_dir = ws_dir / "attachments"
    att_dir.mkdir(parents=True)
    fake_temp.mkdir(parents=True)

    sample_mp4 = ws_dir / "raw_clip.mp4"
    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc=duration=4.0:size=640x360:rate=30",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=4.0",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(sample_mp4),
        ],
        check=True,
        capture_output=True,
    )
    att_mp4 = att_dir / "added_broll.mp4"
    att_mp4.write_bytes(sample_mp4.read_bytes())
    out_mp4 = slug_dir / "01_main_clip.mp4"
    out_mp4.write_bytes(sample_mp4.read_bytes())
    (ws_dir / "words.json").write_text(
        json.dumps([{"word": "Main", "start": 0.2, "end": 0.8, "probability": 0.99}]),
        encoding="utf-8",
    )

    manifest = {
        "video_title": "Added Caps Demo",
        "video_url": "https://www.youtube.com/watch?v=caps777",
        "video_duration": 30.0,
        "caption_preset": "Clean Bold White",
        "whisper_model": "base",
        "clips": [
            {
                "index": 1,
                "clip_title": "Main Clip",
                "start_seconds": 0.0,
                "end_seconds": 4.0,
                "virality_score": 9,
                "reason": "Testing added clip auto-captions.",
                "file_path": str(out_mp4),
                "word_count": 1,
                "encoder_used": "libx264",
                "whisper_device_used": "cpu",
                "layout_mode": "fill",
            }
        ],
    }
    (slug_dir / "clips_metadata.json").write_text(json.dumps(manifest), encoding="utf-8")

    monkeypatch.setattr(server, "OUTPUT_DIR", fake_out)
    monkeypatch.setattr(server, "TEMP_DIR", fake_temp)

    captured_calls: list[dict[str, object]] = []

    def _fake_transcribe(
        clip_path: Path,
        model_size: str = "base",
        cancel_event=None,
        start_seconds: float | None = None,
        duration_seconds: float | None = None,
    ):
        captured_calls.append(
            {
                "path": clip_path.name,
                "start": start_seconds,
                "dur": duration_seconds,
            }
        )
        return (
            [
                transcriber.WordTimestamp("Added", 0.15, 0.55, 0.98),
                transcriber.WordTimestamp("Clip", 0.6, 1.05, 0.99),
            ],
            "cpu",
        )

    monkeypatch.setattr(server, "transcribe_clip_words", _fake_transcribe)

    client = TestClient(server.app)

    # 1. Transcribe trimmed slice [1.0, 3.0] of an added attachment clip
    tr_resp = client.post(
        "/api/clips/added_caps_demo_777/1/transcribe-segment",
        json={
            "segment_id": "att_1",
            "segment_kind": "attachment",
            "segment_source_filename": "added_broll.mp4",
            "trim_start": 1.0,
            "trim_end": 3.0,
        },
    )
    assert tr_resp.status_code == 200, tr_resp.text
    tbody = tr_resp.json()
    assert tbody["segment_id"] == "att_1"
    assert [w["word"] for w in tbody["words"]] == ["Added", "Clip"]
    assert len(captured_calls) == 1
    assert captured_calls[0]["path"] == "added_broll.mp4"
    assert captured_calls[0]["start"] == 1.0
    assert captured_calls[0]["dur"] == 2.0

    # 2. Library clip reuses cached words.json in 0ms without invoking Whisper!
    lib_resp = client.post(
        "/api/clips/added_caps_demo_777/1/transcribe-segment",
        json={
            "segment_id": "lib_1",
            "segment_kind": "library_clip",
            "segment_source_video_slug": "added_caps_demo_777",
            "segment_source_clip_index": 1,
            "trim_start": 0.0,
            "trim_end": 4.0,
        },
    )
    assert lib_resp.status_code == 200, lib_resp.text
    assert lib_resp.json()["device"] == "cached"
    assert [w["word"] for w in lib_resp.json()["words"]] == ["Main"]
    assert len(captured_calls) == 1  # Whisper was NOT called!

    # 3. Save sticky captions carrying `segment_id` -> persists cleanly on reload
    save_resp = client.patch(
        "/api/clips/added_caps_demo_777/1",
        json={
            "clip_title": "Main Clip",
            "reason": "Testing added clip auto-captions.",
            "start_seconds": 0.0,
            "end_seconds": 4.0,
            "layout_mode": "fill",
            "caption_items": [
                {
                    "id": "cap_att_1",
                    "text": "Added Clip",
                    "start_seconds": 0.15,
                    "end_seconds": 1.05,
                    "segment_id": "att_1",
                }
            ],
        },
    )
    assert save_resp.status_code == 200, save_resp.text
    saved_caps = save_resp.json()["clip"]["caption_items"]
    assert saved_caps[0]["segment_id"] == "att_1"


def test_transcriber_defaults_to_english_and_filters_nonspeech_hallucinations(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Whisper defaults to English ('en') and drops high no_speech_prob / low-logprob gibberish."""
    from types import SimpleNamespace
    import numpy as np

    captured: dict[str, object] = {}

    class _FakeWhisperModel:
        def transcribe(self, audio_array, **kwargs):
            captured.update(kwargs)
            fake_segments = [
                # Hallucinated Lithuanian gibberish on engine noise -> must be filtered out!
                SimpleNamespace(
                    text="Sūrtynius, nūlis",
                    start=0.0,
                    end=1.4,
                    no_speech_prob=0.82,
                    avg_logprob=-1.5,
                    words=[SimpleNamespace(word="Sūrtynius,", start=0.1, end=0.7, probability=0.2)],
                ),
                # Real clear English speech -> kept!
                SimpleNamespace(
                    text="Hello world",
                    start=1.6,
                    end=2.6,
                    no_speech_prob=0.05,
                    avg_logprob=-0.22,
                    words=[
                        SimpleNamespace(word="Hello", start=1.6, end=2.0, probability=0.97),
                        SimpleNamespace(word="world", start=2.1, end=2.6, probability=0.98),
                    ],
                ),
            ]
            return iter(fake_segments), SimpleNamespace(language=kwargs.get("language") or "en")

    monkeypatch.setattr(transcriber, "_get_whisper_model", lambda **_kw: _FakeWhisperModel())

    words = transcriber._run_word_transcription(
        audio_array=np.zeros(16000, dtype=np.float32),
        model_size="base",
        device="cpu",
        compute_type="int8",
    )
    assert captured["language"] == "en"
    assert captured["vad_filter"] is True
    assert captured["condition_on_previous_text"] is False
    assert [w.word for w in words] == ["Hello", "world"]

    # Explicit "auto" maps cleanly to language=None
    transcriber._run_word_transcription(
        audio_array=np.zeros(16000, dtype=np.float32),
        model_size="base",
        device="cpu",
        compute_type="int8",
        language="auto",
    )
    assert captured["language"] is None


def test_dead_air_gap_before_and_audio_beats_persistence_and_export(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Dragging a clip forward creates black dead air (`gap_before`) and audio beat points
    persist instantly (zero re-render) and bake cleanly into the exported 1080x1920 MP4."""
    import json
    import subprocess
    from fastapi.testclient import TestClient

    import server

    hw = config.detect_hardware()
    assert hw.ffmpeg_path is not None

    fake_out = tmp_path / "output"
    fake_temp = tmp_path / "temp"
    slug_dir = fake_out / "dead_air_beats_101"
    ws_dir = slug_dir / ".workspace" / "clip_01"
    ws_dir.mkdir(parents=True)

    raw_clip = ws_dir / "raw_clip.mp4"
    out_mp4 = slug_dir / "01_dead_air.mp4"
    music_wav = tmp_path / "beat_track.wav"

    # Generate a 2.0s test clip and a 4.0s test audio file
    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=640x360:rate=30:duration=2",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=2",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(raw_clip),
        ],
        check=True,
    )
    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=220:duration=4",
            str(music_wav),
        ],
        check=True,
    )
    out_mp4.write_bytes(raw_clip.read_bytes())

    manifest = {
        "video_title": "Dead Air & Beats Demo",
        "video_url": "local://demo",
        "video_duration": 2.0,
        "caption_preset": "TikTok Classic (Yellow Highlight)",
        "whisper_model": "base",
        "clips": [
            {
                "index": 1,
                "clip_title": "Dead Air Intro",
                "start_seconds": 0.0,
                "end_seconds": 2.0,
                "virality_score": 9,
                "reason": "Test beat alignment",
                "file_path": str(out_mp4),
                "layout_mode": "fill",
                "crop_zoom": 1.0,
                "hook_enabled": False,
                "caption_enabled": False,
                "render_dirty": False,
            }
        ],
    }
    (slug_dir / "clips_metadata.json").write_text(json.dumps(manifest), encoding="utf-8")

    monkeypatch.setattr(server, "OUTPUT_DIR", fake_out)
    monkeypatch.setattr(server, "TEMP_DIR", fake_temp)

    client = TestClient(server.app)

    # 1. Upload external music track
    with music_wav.open("rb") as fh:
        up_resp = client.post(
            "/api/clips/dead_air_beats_101/1/audio",
            files={"file": ("beat_track.wav", fh, "audio/wav")},
        )
    assert up_resp.status_code == 200, up_resp.text
    audio_obj = up_resp.json()["audio"]

    # 2. Save clip pushed forward by 1.2s of pure black dead air + 3 beat points (instant 0s save!)
    patch_resp = client.patch(
        "/api/clips/dead_air_beats_101/1",
        json={
            "clip_title": "Dead Air Intro",
            "reason": "Aligned to beat 1.2s",
            "start_seconds": 0.0,
            "end_seconds": 2.0,
            "layout_mode": "fill",
            "crop_zoom": 1.0,
            "hook_enabled": False,
            "caption_enabled": False,
            "timeline_segments": [
                {
                    "id": "main",
                    "kind": "main",
                    "label": "Dead Air Intro",
                    "duration": 2.0,
                    "trim_start": 0.0,
                    "trim_end": 2.0,
                    "fit_mode": "cover",
                    "muted": False,
                    "volume": 1.0,
                    "crop_zoom": 1.0,
                    "crop_x": 0.0,
                    "crop_y": 0.0,
                    "gap_before": 1.2,
                    "transition_type": "none",
                    "transition_duration": 0.4,
                }
            ],
            "audio_items": [
                {
                    "id": audio_obj["id"],
                    "label": "Beat Track",
                    "source_filename": audio_obj["source_filename"],
                    "duration": audio_obj["duration"],
                    "start_seconds": 0.0,
                    "end_seconds": 3.2,
                    "trim_start": 0.0,
                    "volume": 0.6,
                    "fade_in": 0.0,
                    "fade_out": 0.0,
                    "muted": False,
                    "beats": [0.4, 1.2, 2.0],
                }
            ],
        },
    )
    assert patch_resp.status_code == 200, patch_resp.text
    pbody = patch_resp.json()
    assert pbody["instant_saved"] is True
    assert pbody["rerendered"] is False
    assert abs(pbody["clip"]["timeline_segments"][0]["gap_before"] - 1.2) < 0.01
    assert abs(pbody["clip"]["total_timeline_duration"] - 3.2) < 0.05
    assert pbody["clip"]["audio_items"][0]["beats"] == [0.4, 1.2, 2.0]

    # 3. Export MP4 bakes 1.2s pure black screen + 2.0s video = ~3.2s 1080x1920 MP4!
    exp_resp = client.post("/api/clips/dead_air_beats_101/1/export")
    assert exp_resp.status_code == 200, exp_resp.text
    assert exp_resp.json()["baked"] is True
    baked_info = renderer.probe_video(Path(exp_resp.json()["clip"]["file_path"]))
    assert baked_info.width == 1080 and baked_info.height == 1920
    assert 2.9 <= baked_info.duration <= 3.5


def test_head_detector_and_hybrid_head_tracker_follows_moving_face() -> None:
    """Verify pure-NumPy YCbCr+edge head detection and hybrid head tracking with anchor offset."""
    import numpy as np
    from src import tracker

    h, w = 240, 135
    n_frames = 10
    rgb_frames = np.full((n_frames, h, w, 3), 24, dtype=np.uint8)

    yy, xx = np.ogrid[:h, :w]
    for i in range(n_frames):
        cx = 36 + i * 6  # head moves rightward from x=36 to x=90
        cy = 68 + i * 2  # head moves slightly downward
        rx, ry = 18, 22
        head_mask = ((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2 <= 1.0
        # Warm skin tone inside oval face
        rgb_frames[i, head_mask] = (218, 168, 134)
        # Add eyes + mouth contrast features inside the face
        rgb_frames[i, cy - 5 : cy - 1, cx - 8 : cx - 3] = (30, 26, 24)
        rgb_frames[i, cy - 5 : cy - 1, cx + 3 : cx + 8] = (30, 26, 24)
        rgb_frames[i, cy + 7 : cy + 10, cx - 6 : cx + 6] = (90, 48, 44)

    det_cx, det_cy, det_w, det_h = tracker.detect_head_in_frame(rgb_frames[0])
    assert abs(det_cx - 36 / w) < 0.12
    assert abs(det_cy - 68 / h) < 0.12
    assert det_w > 0.15 and det_h > 0.10

    feats = tracker.build_head_tracking_features(rgb_frames)
    ts = [i * 0.2 for i in range(n_frames)]
    kfs, conf = tracker.track_region_in_frames(
        frames=feats,
        timestamps=ts,
        anchor_index=0,
        init_x=det_cx,
        init_y=det_cy,
        init_w=det_w,
        init_h=det_h,
    )
    assert len(kfs) >= 2
    assert conf >= 0.70
    assert kfs[-1].x > kfs[0].x + 0.25

    above_kfs = tracker._apply_anchor_offset_to_keyframes(
        kfs,
        anchor="above",
        head_box=(det_cx, det_cy, det_w, det_h),
        elem_x=det_cx,
        elem_y=det_cy,
    )
    assert above_kfs[0].y < kfs[0].y - 0.05


def test_bg_color_blur_custom_caption_style_and_keyframed_overlay_export(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify instant save & 1080x1920 export with custom solid background color, adjustable blur,
    rich custom caption style, and keyframed Hook + Caption overlays."""
    import json
    import subprocess
    from fastapi.testclient import TestClient

    import server

    hw = config.detect_hardware()
    assert hw.ffmpeg_path is not None

    fake_out = tmp_path / "output"
    fake_temp = tmp_path / "temp"
    slug_dir = fake_out / "rich_studio_202"
    ws_dir = slug_dir / ".workspace" / "clip_01"
    ws_dir.mkdir(parents=True)

    raw_clip = ws_dir / "raw_clip.mp4"
    out_mp4 = slug_dir / "01_styled.mp4"

    subprocess.run(
        [
            hw.ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=640x360:rate=30:duration=2",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=2",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(raw_clip),
        ],
        check=True,
    )
    out_mp4.write_bytes(raw_clip.read_bytes())

    manifest = {
        "video_title": "Styled Studio Demo",
        "video_url": "local://styled",
        "video_duration": 2.0,
        "caption_preset": "Hormozi Box (Amber Pill)",
        "whisper_model": "base",
        "clips": [
            {
                "index": 1,
                "clip_title": "Styled Clip",
                "start_seconds": 0.0,
                "end_seconds": 2.0,
                "virality_score": 9,
                "reason": "Test rich styling",
                "file_path": str(out_mp4),
                "layout_mode": "wide",
                "crop_zoom": 0.45,
                "hook_enabled": True,
                "caption_enabled": True,
                "render_dirty": False,
            }
        ],
    }
    (slug_dir / "clips_metadata.json").write_text(json.dumps(manifest), encoding="utf-8")

    monkeypatch.setattr(server, "OUTPUT_DIR", fake_out)
    monkeypatch.setattr(server, "TEMP_DIR", fake_temp)

    client = TestClient(server.app)

    patch_resp = client.patch(
        "/api/clips/rich_studio_202/1",
        json={
            "clip_title": "Styled Clip",
            "reason": "Custom bg + styled keyframed captions",
            "start_seconds": 0.0,
            "end_seconds": 2.0,
            "layout_mode": "wide",
            "crop_zoom": 0.45,
            "bg_mode": "color",
            "bg_color": "#1E1B4B",
            "bg_blur": 12.0,
            "hook_enabled": True,
            "hook_text": "Watch This",
            "caption_enabled": True,
            "caption_preset": "Hormozi Box (Amber Pill)",
            "caption_style": {
                "font_name": "Impact",
                "primary_color_hex": "#FFFFFF",
                "highlight_color_hex": "#FF2E93",
                "box_enabled": True,
                "box_color_hex": "#111111",
                "box_opacity": 0.85,
                "box_radius": 24,
                "letter_spacing": 2.0,
            },
            "hook_items": [
                {
                    "id": "hk_1",
                    "text": "Watch This",
                    "start_seconds": 0.0,
                    "end_seconds": 1.8,
                    "style": "pill",
                    "x": 0.5,
                    "y": 0.16,
                    "scale": 1.05,
                    "keyframes": [
                        {"t": 0.0, "x": 0.35, "y": 0.16, "scale": 1.0},
                        {"t": 1.5, "x": 0.65, "y": 0.20, "scale": 1.1},
                    ],
                }
            ],
            "caption_items": [
                {
                    "id": "cp_1",
                    "text": "FOLLOW MY HEAD",
                    "start_seconds": 0.1,
                    "end_seconds": 1.9,
                    "x": 0.5,
                    "y": 0.72,
                    "scale": 1.0,
                    "keyframes": [
                        {"t": 0.1, "x": 0.40, "y": 0.70, "scale": 1.0},
                        {"t": 1.8, "x": 0.62, "y": 0.66, "scale": 1.05},
                    ],
                }
            ],
        },
    )
    assert patch_resp.status_code == 200, patch_resp.text
    saved = patch_resp.json()
    assert saved["instant_saved"] is True
    assert saved["clip"]["bg_mode"] == "color"
    assert saved["clip"]["bg_color"] == "#1E1B4B"
    assert saved["clip"]["caption_style"]["highlight_color_hex"] == "#FF2E93"
    assert len(saved["clip"]["caption_items"][0]["keyframes"]) == 2

    # Export renders solid indigo background + unified 1080x1920 RGBA keyframed Hook & Caption overlay!
    exp_resp = client.post("/api/clips/rich_studio_202/1/export")
    assert exp_resp.status_code == 200, exp_resp.text
    assert exp_resp.json()["baked"] is True
    out_info = renderer.probe_video(Path(exp_resp.json()["clip"]["file_path"]))
    assert out_info.width == 1080 and out_info.height == 1920
    assert 1.7 <= out_info.duration <= 2.3
























