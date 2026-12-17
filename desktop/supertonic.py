#!/usr/bin/env python3
"""Offline Supertonic-3 ONNX adapter. Reads one JSON request and writes PCM16 WAV."""

from __future__ import annotations

import io
import json
import math
import os
import re
import select
import sys
import threading
import time
import unicodedata
import wave
from contextlib import contextmanager
from pathlib import Path


MODEL_DIR = Path("/home/user/openjarvis-local/models/supertonic-3")
VOICES = frozenset({*(f"M{i}" for i in range(1, 6)), *(f"F{i}" for i in range(1, 6))})
LANGUAGES = frozenset({"ko", "en"})
MAX_TEXT = 1200
MAX_AUDIO_SECONDS = 300
MAX_WAV_BYTES = 32 * 1024 * 1024
STEPS = 8
MAX_RUNTIME_SECONDS = 90


class SynthesisError(Exception):
    pass


def _fail(message: str) -> None:
    # Keep diagnostics generic: never echo user text, paths, or raw runtime errors.
    sys.stderr.write(f"supertonic: {message}\n")


def _hard_timeout() -> None:
    _fail("synthesis exceeded the 90 second limit")
    os._exit(124)


@contextmanager
def _quiet_native_stderr():
    """Hide native runtime diagnostics while preserving our sanitized messages."""
    sys.stderr.flush()
    saved = os.dup(2)
    null = os.open(os.devnull, os.O_WRONLY)
    try:
        os.dup2(null, 2)
        yield
    finally:
        sys.stderr.flush()
        os.dup2(saved, 2)
        os.close(saved)
        os.close(null)


def _read_request() -> dict:
    raw = sys.stdin.buffer.readline(16_384)
    if len(raw) >= 16_384:
        raise SynthesisError("request is too large")
    try:
        request = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise SynthesisError("invalid request") from None
    if not isinstance(request, dict) or set(request) != {"voice", "lang", "speed", "text"}:
        raise SynthesisError("invalid request fields")
    voice, lang, speed, text = (request[k] for k in ("voice", "lang", "speed", "text"))
    if not isinstance(voice, str) or voice not in VOICES:
        raise SynthesisError("unsupported voice")
    if not isinstance(lang, str) or lang not in LANGUAGES:
        raise SynthesisError("unsupported language")
    if isinstance(speed, bool) or not isinstance(speed, (int, float)) or not math.isfinite(speed) or not 0.8 <= speed <= 1.2:
        raise SynthesisError("speed out of range")
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT or "\x00" in text:
        raise SynthesisError("text must contain 1 to 1200 characters")
    return {"voice": voice, "lang": lang, "speed": float(speed), "text": text.strip()}


def _normalize_text(text: str, lang: str) -> str:
    text = unicodedata.normalize("NFKD", text)
    cleaned = []
    for char in text:
        codepoint = ord(char)
        category = unicodedata.category(char)
        if char.isspace():
            cleaned.append(" ")
        elif 0xFE00 <= codepoint <= 0xFE0F or 0xE0100 <= codepoint <= 0xE01EF:
            continue
        elif category in {"Cc", "Cs", "Cf"}:
            continue
        elif category in {"So", "Sk"} or codepoint > 0xFFFF:
            # Decorative symbols and emoji are not spoken by the model.
            cleaned.append(" ")
        else:
            cleaned.append(char)
    text = "".join(cleaned)
    # Match the public ONNX text preprocessor's common punctuation cleanup.
    for old, new in (("–", "-"), ("‑", "-"), ("—", "-"), ("_", " "),
                     ("“", '"'), ("”", '"'), ("‘", "'"), ("’", "'"),
                     ("[", " "), ("]", " "), ("|", " "), ("/", " "),
                     ("#", " "), ("→", " "), ("←", " ")):
        text = text.replace(old, new)
    text = re.sub(r"[♥☆♡©\\]", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    if not text:
        raise SynthesisError("text is empty after normalization")
    if not re.search(r"[.!?;:,'\")\]}…。」』〗〉》›»]$", text):
        text += "."
    return f"<{lang}>{text}</{lang}>"


def _split_text(text: str, limit: int) -> list[str]:
    """Split at sentence/space boundaries, with a hard character limit."""
    text = text.strip()
    pieces: list[str] = []
    while len(text) > limit:
        boundary = max(text.rfind(mark, 0, limit + 1) for mark in ".!?。！？;；,， \t")
        if boundary < max(24, limit // 3):
            boundary = limit
        else:
            boundary += 1
        piece, text = text[:boundary].strip(), text[boundary:].strip()
        if piece:
            pieces.append(piece)
    if text:
        pieces.append(text)
    if not pieces:
        raise SynthesisError("text is empty")
    return pieces


def _load_assets(voice_name: str):
    os.environ["ORT_LOG_SEVERITY_LEVEL"] = "3"
    try:
        with _quiet_native_stderr():
            import numpy as np
            import onnxruntime as ort
    except Exception:
        raise SynthesisError("ONNX Runtime dependencies are unavailable") from None

    onnx_dir = MODEL_DIR / "onnx"
    style_path = MODEL_DIR / "voice_styles" / f"{voice_name}.json"
    required = ("tts.json", "unicode_indexer.json", "duration_predictor.onnx",
                "text_encoder.onnx", "vector_estimator.onnx", "vocoder.onnx")
    if any(not (onnx_dir / name).is_file() for name in required) or not style_path.is_file():
        raise SynthesisError("Supertonic-3 model assets are not ready")

    try:
        cfg = json.loads((onnx_dir / "tts.json").read_text(encoding="utf-8"))
        indexer = json.loads((onnx_dir / "unicode_indexer.json").read_text(encoding="utf-8"))
        voice = json.loads(style_path.read_text(encoding="utf-8"))
        sample_rate = int(cfg["ae"]["sample_rate"])
        base_chunk = int(cfg["ae"]["base_chunk_size"])
        compress = int(cfg["ttl"]["chunk_compress_factor"])
        latent_dim = int(cfg["ttl"]["latent_dim"])
        ttl = _read_style(np, voice["style_ttl"])
        dp = _read_style(np, voice["style_dp"])
    except SynthesisError:
        raise
    except Exception:
        raise SynthesisError("model metadata is invalid") from None
    if not (8000 <= sample_rate <= 96000 and 1 <= base_chunk <= 8192 and
            1 <= compress <= 32 and 1 <= latent_dim <= 1024 and
            isinstance(indexer, (dict, list)) and len(indexer) <= 0x110000):
        raise SynthesisError("model metadata is out of range")

    options = ort.SessionOptions()
    options.intra_op_num_threads = max(1, min(4, __import__("os").cpu_count() or 1))
    options.inter_op_num_threads = 1
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    options.log_severity_level = 3
    providers = ["CPUExecutionProvider"]
    sessions = {}
    try:
        with _quiet_native_stderr():
            for filename, key in (("duration_predictor.onnx", "dp"),
                                  ("text_encoder.onnx", "text"),
                                  ("vector_estimator.onnx", "vector"),
                                  ("vocoder.onnx", "vocoder")):
                sessions[key] = ort.InferenceSession(str(onnx_dir / filename),
                                                      sess_options=options, providers=providers)
    except Exception:
        raise SynthesisError("ONNX model initialization failed") from None
    return np, indexer, ttl, dp, sessions, sample_rate, base_chunk, compress, latent_dim


def _read_style(np, value):
    dims = value.get("dims")
    data = value.get("data")
    if (not isinstance(dims, list) or len(dims) != 3 or dims[0] != 1 or
            any(not isinstance(x, int) or x < 1 or x > 4096 for x in dims) or
            not isinstance(data, list) or math.prod(dims) > 1_000_000):
        raise SynthesisError("voice style is invalid")
    try:
        array = np.asarray(data, dtype=np.float32)
        if array.size != math.prod(dims):
            raise ValueError
        array = array.reshape(dims)
    except (TypeError, ValueError):
        raise SynthesisError("voice style is invalid") from None
    if not np.isfinite(array).all():
        raise SynthesisError("voice style is invalid")
    return array


def _mask(np, lengths):
    max_len = int(lengths.max())
    return (np.arange(max_len)[None, :] < lengths[:, None]).astype(np.float32)[:, None, :]


def _synthesize_chunk(np, indexer, ttl, dp, sessions, lang, speed, text,
                      sample_rate, base_chunk, compress, latent_dim, total_samples):
    normalized = _normalize_text(text, lang)
    ids_list = []
    for char in normalized:
        codepoint = ord(char)
        idx = (indexer[codepoint] if isinstance(indexer, list) and codepoint < len(indexer)
               else indexer.get(str(codepoint)) if isinstance(indexer, dict) else None)
        if not isinstance(idx, int) or idx < 0:
            raise SynthesisError("text contains unsupported characters")
        ids_list.append(idx)
    if not ids_list:
        raise SynthesisError("text has no supported characters")
    text_ids = np.asarray([ids_list], dtype=np.int64)
    text_mask = _mask(np, np.asarray([len(ids_list)], dtype=np.int64))

    try:
        duration = sessions["dp"].run(None, {
            "text_ids": text_ids, "style_dp": dp, "text_mask": text_mask,
        })[0]
        duration = np.asarray(duration, dtype=np.float32).reshape(-1) / speed
        if duration.size != 1 or not np.isfinite(duration[0]) or not 0.01 <= float(duration[0]) <= 60:
            raise SynthesisError("predicted audio duration is out of range")
        wav_length = int(float(duration[0]) * sample_rate)
        max_samples = min(MAX_AUDIO_SECONDS * sample_rate, (MAX_WAV_BYTES - 44) // 2)
        if total_samples + wav_length > max_samples:
            raise SynthesisError("audio exceeds the duration limit")
        text_emb = sessions["text"].run(None, {
            "text_ids": text_ids, "style_ttl": ttl, "text_mask": text_mask,
        })[0]
        chunk_size = base_chunk * compress
        latent_length = (wav_length + chunk_size - 1) // chunk_size
        latent_width = latent_dim * compress
        latent_mask = _mask(np, np.asarray([(wav_length + chunk_size - 1) // chunk_size], dtype=np.int64))
        noisy = np.random.standard_normal((1, latent_width, latent_length)).astype(np.float32)
        noisy *= latent_mask
        total_step = np.asarray([STEPS], dtype=np.float32)
        for step in range(STEPS):
            noisy = sessions["vector"].run(None, {
                "noisy_latent": noisy,
                "text_emb": text_emb,
                "style_ttl": ttl,
                "text_mask": text_mask,
                "latent_mask": latent_mask,
                "current_step": np.asarray([step], dtype=np.float32),
                "total_step": total_step,
            })[0]
        audio = sessions["vocoder"].run(None, {"latent": noisy})[0]
    except SynthesisError:
        raise
    except Exception:
        raise SynthesisError("ONNX synthesis failed") from None
    audio = np.asarray(audio, dtype=np.float32).reshape(-1)[:wav_length]
    if audio.size == 0 or not np.isfinite(audio).all():
        raise SynthesisError("ONNX synthesis returned invalid audio")
    return np.clip(audio, -1.0, 1.0), wav_length


def _wav_bytes(request) -> bytes:
    (np, indexer, ttl, dp, sessions, sample_rate,
     base_chunk, compress, latent_dim) = _load_assets(request["voice"])
    limit = 120 if request["lang"] == "ko" else 300
    chunks = _split_text(request["text"], limit)
    waves = []
    total_samples = 0
    for i, chunk in enumerate(chunks):
        # The desktop app keeps its input pipe open until playback is cancelled.
        if "--watch-stdin" in sys.argv and select.select([sys.stdin], [], [], 0)[0]:
            raise SynthesisError("cancelled")
        if i:
            silence = int(sample_rate * 0.3)
            total_samples += silence
            if total_samples > min(MAX_AUDIO_SECONDS * sample_rate, (MAX_WAV_BYTES - 44) // 2):
                raise SynthesisError("audio exceeds the duration limit")
            waves.append(np.zeros(silence, dtype=np.float32))
        audio, duration = _synthesize_chunk(np, indexer, ttl, dp, sessions,
                                             request["lang"], request["speed"], chunk,
                                             sample_rate, base_chunk, compress, latent_dim,
                                             total_samples)
        waves.append(audio)
        total_samples += duration
    audio = np.concatenate(waves) if len(waves) > 1 else waves[0]
    pcm = np.rint(np.clip(audio, -1.0, 1.0) * 32767.0).astype("<i2", copy=False).tobytes()
    if len(pcm) + 44 > MAX_WAV_BYTES:
        raise SynthesisError("audio exceeds the output size limit")
    out = io.BytesIO()
    with wave.open(out, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(sample_rate)
        wav.writeframes(pcm)
    return out.getvalue()


def main() -> int:
    started = time.time()
    sys.stderr.write(json.dumps({
        "pid": os.getpid(), "ppid": os.getppid(), "started": started,
    }, separators=(",", ":")) + "\n")
    sys.stderr.flush()
    watchdog = threading.Timer(MAX_RUNTIME_SECONDS, _hard_timeout)
    watchdog.daemon = True
    watchdog.start()
    try:
        request = _read_request()
        sys.stdout.buffer.write(_wav_bytes(request))
        sys.stdout.buffer.flush()
        return 0
    except SynthesisError as error:
        _fail(str(error))
        return 1
    except Exception:
        _fail("unexpected local synthesis failure")
        return 1
    finally:
        watchdog.cancel()


if __name__ == "__main__":
    sys.exit(main())
