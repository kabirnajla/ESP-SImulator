// Procedural Web Audio API Piezo Buzzer Synthesizer (zero external audio files)

class PiezoBuzzerSynth {
  private ctx: AudioContext | null = null;
  private osc: OscillatorNode | null = null;
  private gain: GainNode | null = null;
  private muted = false;
  private currentFreq = 0;

  setMuted(m: boolean) {
    this.muted = m;
    if (m) this.stop();
  }

  updateFrequency(freqHz: number) {
    if (this.muted || freqHz <= 20) {
      this.stop();
      return;
    }
    if (Math.abs(freqHz - this.currentFreq) < 1 && this.osc) return;

    try {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }

      if (!this.osc || !this.gain) {
        this.osc = this.ctx.createOscillator();
        this.gain = this.ctx.createGain();
        this.osc.type = 'square';
        this.gain.gain.value = 0.035;
        this.osc.connect(this.gain);
        this.gain.connect(this.ctx.destination);
        this.osc.start();
      }
      this.osc.frequency.setTargetAtTime(freqHz, this.ctx.currentTime, 0.01);
      this.currentFreq = freqHz;
    } catch {
      // Ignore audio autoplay restrictions before user gesture
    }
  }

  stop() {
    if (this.osc) {
      try {
        this.osc.stop();
        this.osc.disconnect();
      } catch {
        // ignore
      }
      this.osc = null;
    }
    if (this.gain) {
      try {
        this.gain.disconnect();
      } catch {
        // ignore
      }
      this.gain = null;
    }
    this.currentFreq = 0;
  }

  dispose() {
    this.stop();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}

export const piezoSynth = new PiezoBuzzerSynth();
