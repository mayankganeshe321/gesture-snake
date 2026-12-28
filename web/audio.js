/* Gesture Snake — Web Audio API Synth Sound Engine */

class ArcadeAudio {
  constructor() {
    this.enabled = true;
    this.ctx = null;
  }

  _ensureCtx() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  _tone(freq, duration = 0.08, type = "sine", gainPeak = 0.11, slideTo = null, delay = 0) {
    if (!this.enabled) return;
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (slideTo !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, slideTo), now + duration);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playEat(combo = 1, nokiaMode = false) {
    const base = 420 + Math.min(combo, 10) * 48;
    if (nokiaMode) {
      this._tone(880, 0.045, "square", 0.06);
    } else {
      this._tone(base, 0.08, "triangle", 0.12, base * 1.45);
      this._tone(base * 1.5, 0.06, "sine", 0.06, base * 2, 0.04);
    }
  }

  playBonus(nokiaMode = false) {
    if (nokiaMode) {
      this._tone(880, 0.05, "square", 0.06, null, 0);
      this._tone(1180, 0.05, "square", 0.06, null, 0.05);
      this._tone(1560, 0.09, "square", 0.06, null, 0.10);
      return;
    }
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
      this._tone(f, 0.12, "triangle", 0.1, null, i * 0.055);
    });
  }

  playStart() {
    this._tone(330, 0.07, "triangle", 0.09, 440, 0);
    this._tone(440, 0.07, "triangle", 0.09, 660, 0.06);
    this._tone(660, 0.12, "sine", 0.08, 880, 0.12);
  }

  playTurn() {
    this._tone(520, 0.025, "sine", 0.025);
  }

  playPause() {
    this._tone(380, 0.08, "triangle", 0.07, 260);
  }

  playGameOver(nokiaMode = false) {
    if (nokiaMode) {
      [440, 370, 311, 247].forEach((f, i) => {
        this._tone(f, 0.12, "square", 0.06, null, i * 0.12);
      });
      return;
    }
    this._tone(280, 0.18, "sawtooth", 0.08, 120, 0);
    this._tone(210, 0.25, "triangle", 0.1, 68, 0.14);
  }

  playCapture() {
    this._tone(740, 0.04, "sine", 0.08, 920);
  }

  playTrained() {
    [587.3, 784, 1174.7].forEach((f, i) => {
      this._tone(f, 0.1, "sine", 0.08, null, i * 0.06);
    });
  }
}

window.ArcadeAudio = ArcadeAudio;
