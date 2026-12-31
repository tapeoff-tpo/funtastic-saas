/**
 * Warehouse & Office barcode scan audio / Korean TTS helpers.
 *
 * - Unlocks Web Audio API AudioContext and warms up SpeechSynthesis on the first user gesture.
 * - Cancels any queued utterances before speaking so rapid barcode scans never lag behind.
 * - Pairs Korean TTS ("오류입니다") with an unmistakable Web Audio error buzzer so workers
 *   stop immediately even when browser/OS TTS is muted, slow, or unavailable.
 */

let sharedAudioContext: AudioContext | null = null
let speechWarmedUp = false

function getAudioContextConstructor(): (new () => AudioContext) | null {
  if (typeof window === 'undefined') return null
  const win = window as unknown as {
    AudioContext?: new () => AudioContext
    webkitAudioContext?: new () => AudioContext
  }
  return win.AudioContext ?? win.webkitAudioContext ?? null
}

function getOrCreateAudioContext(): AudioContext | null {
  if (sharedAudioContext) return sharedAudioContext
  const Ctor = getAudioContextConstructor()
  if (!Ctor) return null
  try {
    sharedAudioContext = new Ctor()
    return sharedAudioContext
  } catch {
    return null
  }
}

export function unlockScanAudio(): void {
  if (typeof window === 'undefined') return

  const ctx = getOrCreateAudioContext()
  if (ctx && ctx.state === 'suspended') {
    void ctx.resume().catch(() => {})
  }

  if (!speechWarmedUp && 'speechSynthesis' in window && window.speechSynthesis) {
    speechWarmedUp = true
    try {
      window.speechSynthesis.getVoices?.()
    } catch {
      // Ignore browser quirks
    }
  }
}

export function speakScanMessage(
  text: string,
  options?: { rate?: number; volume?: number; pitch?: number },
): void {
  if (typeof window === 'undefined') return
  const synthesis = window.speechSynthesis
  const UtteranceCtor = window.SpeechSynthesisUtterance
  if (!synthesis || typeof UtteranceCtor !== 'function') return

  try {
    synthesis.cancel()
    const utterance = new UtteranceCtor(text)
    utterance.lang = 'ko-KR'
    utterance.rate = options?.rate ?? 1.0
    utterance.volume = options?.volume ?? 1.0
    if (options?.pitch != null) {
      utterance.pitch = options.pitch
    }
    synthesis.speak(utterance)
  } catch {
    // Never break scan UI if browser TTS throws
  }
}

export function playErrorBuzzer(): void {
  const ctx = getOrCreateAudioContext()
  if (!ctx) return

  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {})
    }
    const now = ctx.currentTime
    const tones = [
      { freq: 880, start: 0, duration: 0.14 },
      { freq: 440, start: 0.16, duration: 0.14 },
      { freq: 330, start: 0.32, duration: 0.22 },
    ]
    for (const tone of tones) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sawtooth'
      osc.frequency.setValueAtTime(tone.freq, now + tone.start)
      gain.gain.setValueAtTime(0.28, now + tone.start)
      gain.gain.exponentialRampToValueAtTime(0.001, now + tone.start + tone.duration)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + tone.start)
      osc.stop(now + tone.start + tone.duration)
    }
  } catch {
    // Ignore audio hardware failures
  }
}

export function playSuccessChime(): void {
  const ctx = getOrCreateAudioContext()
  if (!ctx) return

  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {})
    }
    const now = ctx.currentTime
    const tones = [
      { freq: 660, start: 0, duration: 0.09 },
      { freq: 880, start: 0.1, duration: 0.14 },
    ]
    for (const tone of tones) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(tone.freq, now + tone.start)
      gain.gain.setValueAtTime(0.2, now + tone.start)
      gain.gain.exponentialRampToValueAtTime(0.001, now + tone.start + tone.duration)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + tone.start)
      osc.stop(now + tone.start + tone.duration)
    }
  } catch {
    // Ignore audio hardware failures
  }
}

export function triggerCancelBlockedAlert(ttsText = '오류입니다'): void {
  playErrorBuzzer()
  speakScanMessage(ttsText || '오류입니다', { rate: 1.0, volume: 1.0 })
}
