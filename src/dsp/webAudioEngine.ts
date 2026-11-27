/**
 * Web Audio API Speaker Playback & Raw 48 kHz Microphone Capture Engine.
 *
 * Explicitly disables browser voice processing (echoCancellation, noiseSuppression,
 * autoGainControl) when capturing microphone input so ultrasonic frequencies
 * between 18.0 kHz and 20.0 kHz are preserved cleanly.
 */

import { SAMPLE_RATE } from './acousticModem';

class WebAudioEngine {
  private ctx: AudioContext | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private playStartTime = 0;
  private playDuration = 0;

  private micStream: MediaStream | null = null;
  private micNode: ScriptProcessorNode | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micRingBuffer: Float32Array = new Float32Array(SAMPLE_RATE * 4);
  private micWriteCount = 0;

  private ensureContext(): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  async playWaveform(
    samples: Float32Array,
    onProgress?: (progress01: number) => void,
    onEnded?: () => void
  ): Promise<void> {
    this.stopPlayback();
    const ctx = this.ensureContext();
    await ctx.resume();

    const buffer = ctx.createBuffer(1, samples.length, SAMPLE_RATE);
    buffer.getChannelData(0).set(samples);

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);

    this.activeSource = src;
    this.playStartTime = ctx.currentTime;
    this.playDuration = buffer.duration;

    let rafId = 0;
    const tick = () => {
      if (!this.activeSource || !this.ctx) return;
      const elapsed = this.ctx.currentTime - this.playStartTime;
      const progress = Math.min(1, Math.max(0, elapsed / Math.max(this.playDuration, 0.001)));
      onProgress?.(progress);
      if (progress < 1) {
        rafId = requestAnimationFrame(tick);
      }
    };

    src.onended = () => {
      cancelAnimationFrame(rafId);
      if (this.activeSource === src) {
        this.activeSource = null;
      }
      onProgress?.(1);
      onEnded?.();
    };

    src.start();
    rafId = requestAnimationFrame(tick);
  }

  stopPlayback(): void {
    if (this.activeSource) {
      try {
        this.activeSource.stop();
        this.activeSource.disconnect();
      } catch {
        // Already stopped
      }
      this.activeSource = null;
    }
  }

  async startMicCapture(onChunkReady: (ringSnapshot: Float32Array, rms: number) => void): Promise<void> {
    this.stopMicCapture();
    const ctx = this.ensureContext();
    await ctx.resume();

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        sampleRate: SAMPLE_RATE,
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });

    this.micStream = stream;
    this.micRingBuffer = new Float32Array(SAMPLE_RATE * 4);
    this.micWriteCount = 0;

    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);

    processor.onaudioprocess = (event) => {
      const input = event.inputBuffer.getChannelData(0);
      const n = input.length;
      this.micRingBuffer.copyWithin(0, n);
      this.micRingBuffer.set(input, this.micRingBuffer.length - n);
      this.micWriteCount += n;

      let sq = 0;
      for (let i = 0; i < n; i++) sq += input[i] * input[i];
      const rms = Math.sqrt(sq / n);

      // Emit a snapshot roughly every ~340 ms (4 blocks of 4096 samples)
      if (this.micWriteCount >= 16384) {
        this.micWriteCount = 0;
        onChunkReady(new Float32Array(this.micRingBuffer), rms);
      }
    };

    const silentSink = ctx.createGain();
    silentSink.gain.value = 0;
    source.connect(processor);
    processor.connect(silentSink);
    silentSink.connect(ctx.destination);
    this.micSource = source;
    this.micNode = processor;
  }

  stopMicCapture(): void {
    if (this.micNode) {
      this.micNode.disconnect();
      this.micNode.onaudioprocess = null;
      this.micNode = null;
    }
    if (this.micSource) {
      this.micSource.disconnect();
      this.micSource = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
  }
}

export const webAudioEngine = new WebAudioEngine();
