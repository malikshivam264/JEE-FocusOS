// Pure Web Audio API ambient sound synthesizer (zero external audio files)

export type AmbientSoundType = 'off' | 'white' | 'brown' | 'rain';

class AmbientAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private activeNodes: AudioNode[] = [];
  private dropletInterval: number | null = null;
  private currentType: AmbientSoundType = 'off';
  private volume = 0.35;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public start(type: AmbientSoundType): void {
    this.stop();
    this.currentType = type;
    if (type === 'off') return;

    const ctx = this.ensureContext();
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.001, ctx.currentTime);
    master.gain.exponentialRampToValueAtTime(Math.max(0.01, this.volume), ctx.currentTime + 0.35);
    master.connect(ctx.destination);
    this.masterGain = master;

    if (type === 'white') {
      const bufferSize = ctx.sampleRate * 3;
      const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const output = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        output[i] = (Math.random() * 2 - 1) * 0.4;
      }
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;

      // Gentle lowpass filter so white noise feels silky rather than harsh
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 4800;

      source.connect(filter);
      filter.connect(master);
      source.start();
      this.activeNodes.push(source, filter, master);
    } else if (type === 'brown') {
      const bufferSize = ctx.sampleRate * 4;
      const buffer = ctx.createBuffer(2, bufferSize, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const output = buffer.getChannelData(ch);
        let lastOut = 0;
        for (let i = 0; i < bufferSize; i++) {
          const white = Math.random() * 2 - 1;
          output[i] = (lastOut + 0.02 * white) / 1.02;
          lastOut = output[i];
          output[i] *= 2.8;
        }
      }
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;

      const lowpass = ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = 620;

      source.connect(lowpass);
      lowpass.connect(master);
      source.start();
      this.activeNodes.push(source, lowpass, master);
    } else if (type === 'rain') {
      // Layer 1: Soft stereo pink-ish rain bed
      const bufferSize = ctx.sampleRate * 4;
      const buffer = ctx.createBuffer(2, bufferSize, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const output = buffer.getChannelData(ch);
        let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
        for (let i = 0; i < bufferSize; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.99886 * b0 + white * 0.0555179;
          b1 = 0.99332 * b1 + white * 0.0750759;
          b2 = 0.96900 * b2 + white * 0.1538520;
          b3 = 0.86650 * b3 + white * 0.3104856;
          b4 = 0.55000 * b4 + white * 0.5329522;
          b5 = -0.7616 * b5 - white * 0.0168980;
          output[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.09;
          b6 = white * 0.115926;
        }
      }

      const rainBed = ctx.createBufferSource();
      rainBed.buffer = buffer;
      rainBed.loop = true;

      const bandpass = ctx.createBiquadFilter();
      bandpass.type = 'bandpass';
      bandpass.frequency.value = 1100;
      bandpass.Q.value = 0.45;

      const highShelf = ctx.createBiquadFilter();
      highShelf.type = 'lowpass';
      highShelf.frequency.value = 3200;

      // Subtle slow LFO for natural rain swell
      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 0.12;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 220;
      lfo.connect(lfoGain);
      lfoGain.connect(bandpass.frequency);

      rainBed.connect(bandpass);
      bandpass.connect(highShelf);
      highShelf.connect(master);

      rainBed.start();
      lfo.start();
      this.activeNodes.push(rainBed, bandpass, highShelf, lfo, lfoGain, master);

      // Layer 2: Soft random raindrop texture pings
      this.dropletInterval = window.setInterval(() => {
        if (!this.ctx || !this.masterGain || this.currentType !== 'rain') return;
        const now = this.ctx.currentTime;
        const osc = this.ctx.createOscillator();
        const dropGain = this.ctx.createGain();
        const freq = 900 + Math.random() * 1400;
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now);
        osc.frequency.exponentialRampToValueAtTime(freq * 0.65, now + 0.045);

        dropGain.gain.setValueAtTime(0.0001, now);
        dropGain.gain.linearRampToValueAtTime(0.025 + Math.random() * 0.02, now + 0.008);
        dropGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);

        osc.connect(dropGain);
        dropGain.connect(this.masterGain);
        osc.start(now);
        osc.stop(now + 0.06);
      }, 240);
    }
  }

  public setVolume(v: number): void {
    this.volume = Math.min(1, Math.max(0.02, v));
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.08);
    }
  }

  public playAlertChime(kind: 'complete' | 'distraction'): void {
    try {
      const ctx = this.ensureContext();
      const now = ctx.currentTime;
      const freqs = kind === 'complete' ? [523.25, 659.25, 783.99] : [330, 261.63];
      freqs.forEach((f, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f, now + i * 0.14);
        gain.gain.setValueAtTime(0.001, now + i * 0.14);
        gain.gain.linearRampToValueAtTime(0.14, now + i * 0.14 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.14 + 0.35);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.14);
        osc.stop(now + i * 0.14 + 0.38);
      });
    } catch {
      // Audio context may be blocked before user gesture
    }
  }

  public stop(): void {
    if (this.dropletInterval !== null) {
      window.clearInterval(this.dropletInterval);
      this.dropletInterval = null;
    }
    for (const node of this.activeNodes) {
      try {
        if ('stop' in node && typeof (node as AudioScheduledSourceNode).stop === 'function') {
          (node as AudioScheduledSourceNode).stop();
        }
        node.disconnect();
      } catch {
        // Ignore already stopped nodes
      }
    }
    this.activeNodes = [];
    this.masterGain = null;
    this.currentType = 'off';
  }
}

export const ambientAudio = new AmbientAudioEngine();
