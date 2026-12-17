// RMS-driven utterance boundary helper. The app owns the microphone and recorder.
export function createDictation({ onEnd, silenceMs = 720, minimumMs = 260, maximumMs = 12000 } = {}) {
  let startedAt = null, lastVoiceAt = null, ended = false;
  function sample(rms, nowMs) {
    if (ended || !Number.isFinite(rms) || !Number.isFinite(nowMs)) return false;
    if (rms >= 0.018) {
      startedAt ??= nowMs;
      lastVoiceAt = nowMs;
    }
    if (startedAt === null) return false;
    const duration = nowMs - startedAt;
    const silentFor = nowMs - (lastVoiceAt ?? startedAt);
    if (duration >= maximumMs || (duration >= minimumMs && silentFor >= silenceMs)) {
      ended = true;
      onEnd?.({ durationMs: duration, silentMs: silentFor, reason: duration >= maximumMs ? 'maximum' : 'silence' });
      return true;
    }
    return false;
  }
  function cancel() { ended = true; startedAt = lastVoiceAt = null; }
  return { sample, cancel };
}
