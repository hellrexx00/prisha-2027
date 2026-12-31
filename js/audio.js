// Soft WebAudio Synthesizer for Prisha's 2027 New Year Sanctuary
// Zero external audio dependencies; respects user mute toggle & WebView autoplay rules.

export class SanctuaryAudio {
  constructor() {
    this.ctx = null;
    this.enabled = false;
    this.loopTimer = null;
    this.stepIndex = 0;
  }

  _ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setEnabled(on) {
    this.enabled = Boolean(on);
    if (this.enabled) {
      this._ensureContext();
      this._startAmbientLoop();
    } else {
      this._stopAmbientLoop();
    }
    return this.enabled;
  }

  _tone(freq, duration = 0.7, volume = 0.08, type = 'sine', delay = 0) {
    if (!this.enabled) return;
    const ctx = this._ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const jitter = 1 + (Math.random() - 0.5) * 0.008;

    osc.type = type;
    osc.frequency.setValueAtTime(freq * jitter, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.05);
  }

  _startAmbientLoop() {
    this._stopAmbientLoop();
    // Dreamy Fmaj9 / Dmin9 pentatonic celesta notes
    const notes = [523.25, 659.25, 783.99, 987.77, 880.0, 659.25, 587.33, 783.99];
    const playStep = () => {
      if (!this.enabled) return;
      const n = notes[this.stepIndex % notes.length];
      this.stepIndex += 1;
      this._tone(n, 1.35, 0.032, 'triangle', 0);
      if (this.stepIndex % 4 === 0) {
        this._tone(n * 0.5, 1.8, 0.026, 'sine', 0.04);
      }
    };
    playStep();
    this.loopTimer = window.setInterval(playStep, 1150);
  }

  _stopAmbientLoop() {
    if (this.loopTimer !== null) {
      window.clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
  }

  playPeakChord() {
    if (!this.enabled) return;
    // Warm sub hit + sparkling music-box chord
    this._tone(130.81, 1.4, 0.09, 'sine', 0);
    [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, idx) => {
      this._tone(f, 1.45, 0.055, 'triangle', idx * 0.055);
    });
  }

  playFirework(pitchShift = 1) {
    if (!this.enabled) return;
    const base = 620 * pitchShift * (0.94 + Math.random() * 0.14);
    this._tone(base * 0.45, 0.25, 0.04, 'sine', 0);
    [1, 1.25, 1.5, 1.875].forEach((mul, idx) => {
      this._tone(base * mul, 0.55, 0.035, 'triangle', 0.08 + idx * 0.035);
    });
  }

  playGiftPop(index = 0) {
    if (!this.enabled) return;
    const roots = [587.33, 659.25, 783.99];
    const root = roots[index % roots.length];
    this._tone(root, 0.45, 0.06, 'triangle', 0);
    this._tone(root * 1.25, 0.55, 0.055, 'triangle', 0.08);
    this._tone(root * 1.5, 0.85, 0.05, 'sine', 0.16);
  }

  playSealBreak() {
    if (!this.enabled) return;
    [440, 554.37, 659.25, 880].forEach((f, idx) => {
      this._tone(f, 1.1, 0.05, 'sine', idx * 0.07);
    });
  }

  playHeartTap(count = 0) {
    if (!this.enabled) return;
    const scale = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5];
    const freq = scale[count % scale.length];
    this._tone(freq, 0.55, 0.05, 'triangle', 0);
    this._tone(freq * 1.5, 0.65, 0.025, 'sine', 0.05);
  }
}
