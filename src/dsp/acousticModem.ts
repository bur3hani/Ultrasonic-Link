/**
 * Dual-Band Hybrid Acoustic Communication Protocol — TypeScript DSP Engine.
 *
 * Wire-compatible mirror of `python/acoustic_modem.py` executing real 48 kHz
 * modulation, room-echo + AWGN channel simulation, zero-phase Butterworth
 * bandpass filtering, FFT analytic chirp matched-filter synchronization, and
 * matched-window Goertzel 4-MFSK frequency-hopping demodulation.
 */

export const SAMPLE_RATE = 48_000;
export const HOP_FREQUENCIES_HZ = [18_400, 18_800, 19_200, 19_600] as const;
export const SYMBOL_DURATION_MS = 10.0;
export const SYMBOL_SAMPLES = Math.round((SAMPLE_RATE * SYMBOL_DURATION_MS) / 1000); // 480
export const FADE_DURATION_MS = 3.0;
export const FADE_SAMPLES = Math.round((SAMPLE_RATE * FADE_DURATION_MS) / 1000); // 144

export const CHIRP_START_HZ = 18_000;
export const CHIRP_END_HZ = 20_000;
export const CHIRP_DURATION_MS = 20.0;
export const CHIRP_SAMPLES = Math.round((SAMPLE_RATE * CHIRP_DURATION_MS) / 1000); // 960
export const CHIRP_FADE_MS = 2.0;
export const CHIRP_GUARD_MS = 10.0;
export const CHIRP_GUARD_SAMPLES = Math.round((SAMPLE_RATE * CHIRP_GUARD_MS) / 1000); // 480

export const HUMAN_TONE_HZ = 900;
export const HUMAN_WPM = 18;
export const HUMAN_DOT_SAMPLES = Math.round(SAMPLE_RATE * (1.2 / HUMAN_WPM)); // 3200

export const SYM_GAP = 0b00;
export const SYM_DOT = 0b01;
export const SYM_DASH = 0b10;
export const SYM_EOF = 0b11;

export enum PacketMode {
  SYNC_BEACON = 0b00,
  SILENT_M2M = 0b01,
  HUMAN_ALERT_M2M = 0b10,
  HUMAN_AUDIBLE_ONLY = 0b11,
}

export enum PacketPriority {
  LOW = 0b00,
  NORMAL = 0b01,
  HIGH = 0b10,
  CRITICAL = 0b11,
}

export type RxTriggerSource = 'continuous' | 'earth_pulse_window' | 'infrasound_beacon';

export const MODE_LABELS: Record<PacketMode, string> = {
  [PacketMode.SYNC_BEACON]: '00 · Sync Beacon / Handoff',
  [PacketMode.SILENT_M2M]: '01 · Silent M2M',
  [PacketMode.HUMAN_ALERT_M2M]: '10 · Human Alert + M2M',
  [PacketMode.HUMAN_AUDIBLE_ONLY]: '11 · Human Audible Only',
};

export const PRIORITY_LABELS: Record<PacketPriority, string> = {
  [PacketPriority.LOW]: '00 · Low',
  [PacketPriority.NORMAL]: '01 · Normal',
  [PacketPriority.HIGH]: '10 · High',
  [PacketPriority.CRITICAL]: '11 · Critical',
};

export const CHAR_TO_MORSE: Record<string, string> = {
  A: '.-',
  B: '-...',
  C: '-.-.',
  D: '-..',
  E: '.',
  F: '..-.',
  G: '--.',
  H: '....',
  I: '..',
  J: '.---',
  K: '-.-',
  L: '.-..',
  M: '--',
  N: '-.',
  O: '---',
  P: '.--.',
  Q: '--.-',
  R: '.-.',
  S: '...',
  T: '-',
  U: '..-',
  V: '...-',
  W: '.--',
  X: '-..-',
  Y: '-.--',
  Z: '--..',
  '0': '-----',
  '1': '.----',
  '2': '..---',
  '3': '...--',
  '4': '....-',
  '5': '.....',
  '6': '-....',
  '7': '--...',
  '8': '---..',
  '9': '----.',
  '.': '.-.-.-',
  ',': '--..--',
  '?': '..--..',
  "'": '.----.',
  '!': '-.-.--',
  '/': '-..-.',
  '(': '-.--.',
  ')': '-.--.-',
  '&': '.-...',
  ':': '---...',
  ';': '-.-.-.',
  '=': '-...-',
  '+': '.-.-.',
  '-': '-....-',
  _: '..--.-',
  '"': '.-..-.',
  $: '...-..-',
  '@': '.--.-.',
  '{': '-.--..',
  '}': '-.----',
  '[': '-..--.',
  ']': '-..---',
  '*': '....--',
  '#': '.....-',
  '%': '..-.--',
  '\\': '-..-..',
  '|': '.-....',
  '<': '.-..--',
  '>': '--..-.',
};

export const MORSE_TO_CHAR: Record<string, string> = Object.fromEntries(
  Object.entries(CHAR_TO_MORSE).map(([ch, code]) => [code, ch])
);

export type SymbolRole = 'header' | 'payload' | 'eof' | 'crc8';

export interface FrameSymbolMeta {
  index: number;
  symbol: number;
  bits: string;
  carrierIdx: number;
  carrierHz: number;
  role: SymbolRole;
  startMs: number;
}

export interface EncodedFrame {
  waveform: Float32Array;
  ultrasonicTrack: Float32Array;
  humanTrack: Float32Array;
  headerByte: number;
  crc8: number;
  mode: PacketMode;
  targetId: number;
  priority: PacketPriority;
  payloadNormalized: string;
  morseString: string;
  symbols: number[];
  symbolMeta: FrameSymbolMeta[];
  durationMs: number;
  leadSilenceSamples: number;
}

export interface SymbolRxDiagnostic {
  index: number;
  powers: [number, number, number, number];
  detectedBin: number;
  decodedSymbol: number;
  snrDb: number;
}

export interface DecodedPacket {
  id: string;
  mode: PacketMode;
  targetId: number;
  priority: PacketPriority;
  payload: string;
  crc8: number;
  expectedCrc8: number;
  crcValid: boolean;
  snrDb: number;
  syncConfidence: number;
  syncSampleIndex: number;
  band: 'ultrasonic' | 'audible_900hz';
  rxTrigger: RxTriggerSource;
  syncEpoch: number | null;
  timestamp: number;
  symbolDiagnostics: SymbolRxDiagnostic[];
}

export interface ChannelParams {
  echoDelayMs: number;
  echoAttenuation: number;
  secondaryEchoDelayMs: number;
  secondaryEchoAttenuation: number;
  snrDb: number;
  seed?: number;
}

export interface LoopbackResult {
  encoded: EncodedFrame;
  receivedAudio: Float32Array;
  decodedPacket: DecodedPacket | null;
  nccTrace: Float32Array;
  nccPeak: number;
  nccPeakMs: number;
  symbolErrorCount: number;
  totalSymbolsCompared: number;
}

export interface DualBandSpectrogram {
  timeAxisMs: number[];
  ultraFreqsHz: number[];
  ultraDb: Float32Array; // [timeSteps * ultraBins]
  humanFreqsHz: number[];
  humanDb: Float32Array; // [timeSteps * humanBins]
  timeSteps: number;
  ultraBins: number;
  humanBins: number;
}

// ---------------------------------------------------------------------------
// CRC-8, Header & 2-Bit Morse Helpers
// ---------------------------------------------------------------------------

export function crc8Smbus(data: Uint8Array, poly = 0x07, init = 0x00): number {
  let crc = init & 0xff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i];
    for (let b = 0; b < 8; b++) {
      if (crc & 0x80) {
        crc = ((crc << 1) ^ poly) & 0xff;
      } else {
        crc = (crc << 1) & 0xff;
      }
    }
  }
  return crc;
}

export function packHeader(mode: PacketMode, targetId: number, priority: PacketPriority): number {
  const clampedTarget = Math.max(0, Math.min(15, Math.floor(targetId)));
  return ((mode & 0x03) << 6) | ((clampedTarget & 0x0f) << 2) | (priority & 0x03);
}

export function unpackHeader(headerByte: number): {
  mode: PacketMode;
  targetId: number;
  priority: PacketPriority;
} | null {
  const modeVal = (headerByte >> 6) & 0x03;
  if (modeVal !== 0 && modeVal !== 1 && modeVal !== 2 && modeVal !== 3) {
    return null;
  }
  return {
    mode: modeVal as PacketMode,
    targetId: (headerByte >> 2) & 0x0f,
    priority: (headerByte & 0x03) as PacketPriority,
  };
}

export function byteTo2BitSymbols(value: number): number[] {
  const v = value & 0xff;
  return [(v >> 6) & 0x03, (v >> 4) & 0x03, (v >> 2) & 0x03, v & 0x03];
}

export function symbolsToByte(symbols: number[]): number {
  return (
    ((symbols[0] & 0x03) << 6) |
    ((symbols[1] & 0x03) << 4) |
    ((symbols[2] & 0x03) << 2) |
    (symbols[3] & 0x03)
  );
}

export function pack2BitSymbols(symbols: number[]): Uint8Array {
  const byteLen = Math.ceil(symbols.length / 4);
  const out = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    const s0 = symbols[i * 4] ?? 0;
    const s1 = symbols[i * 4 + 1] ?? 0;
    const s2 = symbols[i * 4 + 2] ?? 0;
    const s3 = symbols[i * 4 + 3] ?? 0;
    out[i] = symbolsToByte([s0, s1, s2, s3]);
  }
  return out;
}

export function textToMorseSymbols(text: string): { symbols: number[]; morseString: string } {
  const normalized = text.toUpperCase();
  const symbols: number[] = [];
  const morseTokens: string[] = [];

  const words = normalized.split(' ');
  for (let w = 0; w < words.length; w++) {
    if (w > 0) {
      if (symbols.length > 0) {
        symbols.push(SYM_GAP, SYM_GAP);
      }
      morseTokens.push('/');
    }
    const charCodes: string[] = [];
    for (const ch of words[w]) {
      const code = CHAR_TO_MORSE[ch];
      if (!code) continue;
      if (charCodes.length > 0) {
        symbols.push(SYM_GAP);
      }
      for (const elem of code) {
        symbols.push(elem === '.' ? SYM_DOT : SYM_DASH);
      }
      charCodes.push(code);
    }
    if (charCodes.length > 0) {
      morseTokens.push(charCodes.join(' '));
    }
  }

  return { symbols, morseString: morseTokens.join(' ') };
}

export function morseSymbolsToText(symbols: number[]): string {
  const outChars: string[] = [];
  let currentCode = '';
  let consecutiveGaps = 0;

  for (const sym of symbols) {
    if (sym === SYM_DOT || sym === SYM_DASH) {
      if (consecutiveGaps >= 2 && outChars.length > 0 && outChars[outChars.length - 1] !== ' ') {
        outChars.push(' ');
      }
      consecutiveGaps = 0;
      currentCode += sym === SYM_DOT ? '.' : '-';
    } else if (sym === SYM_GAP) {
      if (currentCode.length > 0) {
        outChars.push(MORSE_TO_CHAR[currentCode] ?? '?');
        currentCode = '';
      }
      consecutiveGaps++;
    } else if (sym === SYM_EOF) {
      break;
    }
  }

  if (currentCode.length > 0) {
    outChars.push(MORSE_TO_CHAR[currentCode] ?? '?');
  }
  return outChars.join('');
}

// ---------------------------------------------------------------------------
// Pulse Shaping, Biquad Filtering, Radix-2 FFT & Goertzel Primitives
// ---------------------------------------------------------------------------

export function buildHanningEnvelope(numSamples: number, fadeSamples: number): Float64Array {
  const env = new Float64Array(numSamples);
  env.fill(1.0);
  const fade = Math.min(fadeSamples, Math.floor(numSamples / 2));
  for (let i = 0; i < fade; i++) {
    env[i] = 0.5 * (1.0 - Math.cos((Math.PI * i) / fade));
    env[numSamples - fade + i] = 0.5 * (1.0 + Math.cos((Math.PI * i) / fade));
  }
  return env;
}

const SYMBOL_ENV = buildHanningEnvelope(SYMBOL_SAMPLES, FADE_SAMPLES);
const CHIRP_ENV = buildHanningEnvelope(
  CHIRP_SAMPLES,
  Math.round((SAMPLE_RATE * CHIRP_FADE_MS) / 1000)
);

// Precompute ultrasonic symbol lookup waveforms
const SYMBOL_WAVEFORMS: Float64Array[] = HOP_FREQUENCIES_HZ.map((freq) => {
  const buf = new Float64Array(SYMBOL_SAMPLES);
  const omega = (2 * Math.PI * freq) / SAMPLE_RATE;
  for (let n = 0; n < SYMBOL_SAMPLES; n++) {
    buf[n] = SYMBOL_ENV[n] * Math.cos(omega * n);
  }
  return buf;
});

// Precompute sync chirp (real TX and complex analytic RX reference)
const SYNC_CHIRP_TX = new Float64Array(CHIRP_SAMPLES);
const SYNC_CHIRP_REF_RE = new Float64Array(CHIRP_SAMPLES);
const SYNC_CHIRP_REF_IM = new Float64Array(CHIRP_SAMPLES);
let SYNC_CHIRP_NORM = 0;

{
  const sweepRate = (CHIRP_END_HZ - CHIRP_START_HZ) / (CHIRP_DURATION_MS / 1000);
  let sumSq = 0;
  for (let n = 0; n < CHIRP_SAMPLES; n++) {
    const t = n / SAMPLE_RATE;
    const phase = 2 * Math.PI * (CHIRP_START_HZ * t + 0.5 * sweepRate * t * t);
    const re = CHIRP_ENV[n] * Math.cos(phase);
    const im = CHIRP_ENV[n] * Math.sin(phase);
    SYNC_CHIRP_TX[n] = re;
    SYNC_CHIRP_REF_RE[n] = re;
    SYNC_CHIRP_REF_IM[n] = im;
    sumSq += re * re + im * im;
  }
  SYNC_CHIRP_NORM = Math.sqrt(sumSq);
}

/** Exact Goertzel single-bin normalized DFT power. */
export function goertzelPower(
  samples: Float32Array | Float64Array,
  startIdx: number,
  length: number,
  targetFreqHz: number,
  sampleRate = SAMPLE_RATE,
  window?: Float64Array
): number {
  const omega = (2 * Math.PI * targetFreqHz) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let sPrev = 0;
  let sPrev2 = 0;
  for (let i = 0; i < length; i++) {
    const raw = samples[startIdx + i] ?? 0;
    const val = window ? raw * window[i] : raw;
    const s = val + coeff * sPrev - sPrev2;
    sPrev2 = sPrev;
    sPrev = s;
  }
  const power = sPrev2 * sPrev2 + sPrev * sPrev - coeff * sPrev * sPrev2;
  return Math.max(0, power) / (length * length);
}

/** Zero-phase forward-backward 2nd-order Butterworth bandpass cascade (4th-order effective). */
function bandpassUltrasonic(input: Float32Array): Float64Array {
  const n = input.length;
  // Center 19,000 Hz, Q = 19000 / 2600 ≈ 7.3
  const f0 = 19_000;
  const bw = 2_600;
  const w0 = (2 * Math.PI * f0) / SAMPLE_RATE;
  const alpha = Math.sin(w0) * Math.sinh((Math.LN2 / 2) * (bw / f0) * (w0 / Math.sin(w0)));
  const a0 = 1 + alpha;
  const b0 = alpha / a0;
  const b1 = 0;
  const b2 = -alpha / a0;
  const a1 = (-2 * Math.cos(w0)) / a0;
  const a2 = (1 - alpha) / a0;

  const fwd = new Float64Array(n);
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;
  for (let i = 0; i < n; i++) {
    const x0 = input[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    fwd[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }

  // Backward pass for zero phase distortion
  const out = new Float64Array(n);
  x1 = x2 = y1 = y2 = 0;
  for (let i = n - 1; i >= 0; i--) {
    const x0 = fwd[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

/** In-place Cooley-Tukey radix-2 FFT (power-of-two lengths). */
function fftInPlace(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wLenRe = Math.cos(ang);
    const wLenIm = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextWRe = wRe * wLenRe - wIm * wLenIm;
        wIm = wRe * wLenIm + wIm * wLenRe;
        wRe = nextWRe;
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

/** Fast FFT-based complex analytic normalized cross-correlation for Sync Chirp detection. */
function computeChirpNCC(filtered: Float64Array): {
  ncc: Float64Array;
  peakIdx: number;
  peakVal: number;
} {
  const n = filtered.length;
  const m = CHIRP_SAMPLES;
  if (n < m) {
    return { ncc: new Float64Array(0), peakIdx: -1, peakVal: 0 };
  }

  // Next power of 2 >= n + m - 1
  let fftLen = 1;
  while (fftLen < n + m) fftLen <<= 1;

  const xRe = new Float64Array(fftLen);
  const xIm = new Float64Array(fftLen);
  const hRe = new Float64Array(fftLen);
  const hIm = new Float64Array(fftLen);

  xRe.set(filtered);
  // Time-reversed conjugate kernel: h[k] = conj(ref[m - 1 - k]) / norm
  for (let k = 0; k < m; k++) {
    hRe[k] = SYNC_CHIRP_REF_RE[m - 1 - k] / SYNC_CHIRP_NORM;
    hIm[k] = -SYNC_CHIRP_REF_IM[m - 1 - k] / SYNC_CHIRP_NORM;
  }

  fftInPlace(xRe, xIm, false);
  fftInPlace(hRe, hIm, false);

  // Multiply in frequency domain
  for (let i = 0; i < fftLen; i++) {
    const a = xRe[i];
    const b = xIm[i];
    const c = hRe[i];
    const d = hIm[i];
    xRe[i] = a * c - b * d;
    xIm[i] = a * d + b * c;
  }

  fftInPlace(xRe, xIm, true);

  // Sliding window energy for normalization
  const cumsum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    cumsum[i + 1] = cumsum[i] + filtered[i] * filtered[i];
  }

  const validLen = n - m + 1;
  const ncc = new Float64Array(validLen);
  let peakIdx = 0;
  let peakVal = 0;
  const sqrt2 = Math.SQRT2;

  for (let i = 0; i < validLen; i++) {
    // Valid correlation index i corresponds to conv output index i + m - 1
    const cRe = xRe[i + m - 1];
    const cIm = xIm[i + m - 1];
    const mag = Math.hypot(cRe, cIm);
    const winEnergy = Math.max(cumsum[i + m] - cumsum[i], 1e-12);
    const val = (sqrt2 * mag) / Math.sqrt(winEnergy);
    ncc[i] = val;
    if (val > peakVal) {
      peakVal = val;
      peakIdx = i;
    }
  }

  return { ncc, peakIdx, peakVal };
}

// ---------------------------------------------------------------------------
// Modulation (TX)
// ---------------------------------------------------------------------------

export function generateHumanMorse(text: string, amplitude = 0.4): Float32Array {
  const dotN = HUMAN_DOT_SAMPLES;
  const dashN = 3 * dotN;
  const intraGapN = dotN;
  const charGapN = 3 * dotN;
  const wordGapN = 7 * dotN;

  const dotEnv = buildHanningEnvelope(dotN, FADE_SAMPLES);
  const dashEnv = buildHanningEnvelope(dashN, FADE_SAMPLES);
  const omega = (2 * Math.PI * HUMAN_TONE_HZ) / SAMPLE_RATE;

  const dotTone = new Float32Array(dotN);
  for (let i = 0; i < dotN; i++) {
    dotTone[i] = amplitude * dotEnv[i] * Math.sin(omega * i);
  }
  const dashTone = new Float32Array(dashN);
  for (let i = 0; i < dashN; i++) {
    dashTone[i] = amplitude * dashEnv[i] * Math.sin(omega * i);
  }

  const chunks: Float32Array[] = [];
  const words = text.toUpperCase().split(' ');
  for (let w = 0; w < words.length; w++) {
    if (w > 0 && chunks.length > 0) {
      chunks.push(new Float32Array(wordGapN));
    }
    const validChars = [...words[w]].filter((ch) => Boolean(CHAR_TO_MORSE[ch]));
    for (let c = 0; c < validChars.length; c++) {
      if (c > 0) {
        chunks.push(new Float32Array(charGapN));
      }
      const code = CHAR_TO_MORSE[validChars[c]];
      for (let e = 0; e < code.length; e++) {
        if (e > 0) {
          chunks.push(new Float32Array(intraGapN));
        }
        chunks.push(code[e] === '.' ? dotTone : dashTone);
      }
    }
  }

  if (chunks.length === 0) return new Float32Array(dotN);

  const totalLen = chunks.reduce((acc, arr) => acc + arr.length, 0);
  const out = new Float32Array(totalLen);
  let offset = 0;
  for (const arr of chunks) {
    out.set(arr, offset);
    offset += arr.length;
  }
  return out;
}

export function encodePacket(options: {
  payload: string;
  targetId: number;
  mode: PacketMode;
  priority: PacketPriority;
  leadSilenceMs?: number;
  tailSilenceMs?: number;
}): EncodedFrame {
  const { payload, targetId, mode, priority, leadSilenceMs = 20, tailSilenceMs = 30 } = options;
  const payloadNormalized = payload.toUpperCase();
  const headerByte = packHeader(mode, targetId, priority);
  const { symbols: payloadSymbols, morseString } = textToMorseSymbols(payloadNormalized);

  const packedPayload = pack2BitSymbols(payloadSymbols);
  const crcInput = new Uint8Array(1 + packedPayload.length);
  crcInput[0] = headerByte;
  crcInput.set(packedPayload, 1);
  const crc8 = crc8Smbus(crcInput);

  const headerSymbols = byteTo2BitSymbols(headerByte);
  const crcSymbols = byteTo2BitSymbols(crc8);
  const frameSymbols = [...headerSymbols, ...payloadSymbols, SYM_EOF, ...crcSymbols];

  const leadN = Math.round((SAMPLE_RATE * leadSilenceMs) / 1000);
  const tailN = Math.round((SAMPLE_RATE * tailSilenceMs) / 1000);

  const symbolMeta: FrameSymbolMeta[] = frameSymbols.map((sym, k) => {
    const carrierIdx = (sym + k) & 0x03;
    let role: SymbolRole = 'payload';
    if (k < 4) role = 'header';
    else if (k === 4 + payloadSymbols.length) role = 'eof';
    else if (k > 4 + payloadSymbols.length) role = 'crc8';

    const startSamples = leadN + CHIRP_SAMPLES + CHIRP_GUARD_SAMPLES + k * SYMBOL_SAMPLES;
    return {
      index: k,
      symbol: sym,
      bits: sym.toString(2).padStart(2, '0'),
      carrierIdx,
      carrierHz: HOP_FREQUENCIES_HZ[carrierIdx],
      role,
      startMs: (startSamples / SAMPLE_RATE) * 1000,
    };
  });

  // Build ultrasonic track
  let ultraTrack: Float32Array;
  if (
    mode === PacketMode.SYNC_BEACON ||
    mode === PacketMode.SILENT_M2M ||
    mode === PacketMode.HUMAN_ALERT_M2M
  ) {
    const ultraLen =
      leadN + CHIRP_SAMPLES + CHIRP_GUARD_SAMPLES + frameSymbols.length * SYMBOL_SAMPLES + tailN;
    ultraTrack = new Float32Array(ultraLen);
    for (let i = 0; i < CHIRP_SAMPLES; i++) {
      ultraTrack[leadN + i] = SYNC_CHIRP_TX[i];
    }
    const symOrigin = leadN + CHIRP_SAMPLES + CHIRP_GUARD_SAMPLES;
    for (let k = 0; k < frameSymbols.length; k++) {
      const carrierIdx = (frameSymbols[k] + k) & 0x03;
      const wf = SYMBOL_WAVEFORMS[carrierIdx];
      const base = symOrigin + k * SYMBOL_SAMPLES;
      for (let i = 0; i < SYMBOL_SAMPLES; i++) {
        ultraTrack[base + i] = wf[i];
      }
    }
  } else {
    ultraTrack = new Float32Array(leadN + tailN);
  }

  // Build human 900 Hz audible track
  let humanTrack: Float32Array;
  if (mode === PacketMode.HUMAN_ALERT_M2M || mode === PacketMode.HUMAN_AUDIBLE_ONLY) {
    const morseAudio = generateHumanMorse(payloadNormalized, 0.4);
    humanTrack = new Float32Array(leadN + morseAudio.length + tailN);
    humanTrack.set(morseAudio, leadN);
  } else {
    humanTrack = new Float32Array(ultraTrack.length);
  }

  const totalLen = Math.max(ultraTrack.length, humanTrack.length);
  const ultraPadded = new Float32Array(totalLen);
  const humanPadded = new Float32Array(totalLen);
  ultraPadded.set(ultraTrack);
  humanPadded.set(humanTrack);

  const mixed = new Float32Array(totalLen);
  for (let i = 0; i < totalLen; i++) {
    let sample = 0;
    if (mode === PacketMode.SYNC_BEACON || mode === PacketMode.SILENT_M2M) {
      sample = 0.85 * ultraPadded[i];
    } else if (mode === PacketMode.HUMAN_ALERT_M2M) {
      sample = 0.55 * ultraPadded[i] + humanPadded[i];
    } else {
      sample = humanPadded[i];
    }
    mixed[i] = Math.max(-0.99, Math.min(0.99, sample));
  }

  return {
    waveform: mixed,
    ultrasonicTrack: ultraPadded,
    humanTrack: humanPadded,
    headerByte,
    crc8,
    mode,
    targetId,
    priority,
    payloadNormalized,
    morseString,
    symbols: frameSymbols,
    symbolMeta,
    durationMs: (totalLen / SAMPLE_RATE) * 1000,
    leadSilenceSamples: leadN,
  };
}

// ---------------------------------------------------------------------------
// Channel Simulation (Multipath Echo + Seeded AWGN)
// ---------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function simulateAcousticChannel(
  waveform: Float32Array,
  params: ChannelParams
): Float32Array {
  const rand = mulberry32(params.seed ?? 42);
  const d1 = Math.max(1, Math.round((SAMPLE_RATE * params.echoDelayMs) / 1000));
  const d2 = Math.max(1, Math.round((SAMPLE_RATE * params.secondaryEchoDelayMs) / 1000));
  const startOffset = 240; // 5 ms air propagation
  const outLen = waveform.length + d2 + 720;
  const out = new Float32Array(outLen);

  let energySum = 0;
  for (let i = 0; i < waveform.length; i++) {
    const s = waveform[i];
    energySum += s * s;
    out[startOffset + i] += s;
    if (params.echoAttenuation > 0) {
      out[startOffset + d1 + i] += params.echoAttenuation * s;
    }
    if (params.secondaryEchoAttenuation > 0) {
      out[startOffset + d2 + i] += params.secondaryEchoAttenuation * s;
    }
  }

  const sigPower = waveform.length > 0 ? energySum / waveform.length : 1e-6;
  const noisePower =
    params.snrDb >= 40 ? 0 : sigPower / Math.pow(10, params.snrDb / 10);
  const noiseStd = Math.sqrt(noisePower);

  if (noiseStd > 0) {
    for (let i = 0; i < outLen; i += 2) {
      const u1 = Math.max(1e-7, rand());
      const u2 = rand();
      const r = Math.sqrt(-2 * Math.log(u1)) * noiseStd;
      const theta = 2 * Math.PI * u2;
      out[i] = Math.max(-1, Math.min(1, out[i] + r * Math.cos(theta)));
      if (i + 1 < outLen) {
        out[i + 1] = Math.max(-1, Math.min(1, out[i + 1] + r * Math.sin(theta)));
      }
    }
  } else {
    for (let i = 0; i < outLen; i++) {
      out[i] = Math.max(-1, Math.min(1, out[i]));
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// Demodulation (Ultrasonic 4-MFSK + Human 900 Hz Morse)
// ---------------------------------------------------------------------------

export function demodulateUltrasonic(
  audio: Float32Array,
  syncThreshold = 0.28
): {
  packet: DecodedPacket | null;
  nccTrace: Float32Array;
  nccPeak: number;
  nccPeakIdx: number;
} {
  const filtered = bandpassUltrasonic(audio);
  const { ncc, peakIdx, peakVal } = computeChirpNCC(filtered);

  // Downsample NCC trace to <= 600 points for crisp UI oscilloscope plotting
  const targetPts = 512;
  const stride = Math.max(1, Math.floor(ncc.length / targetPts));
  const traceLen = Math.ceil(ncc.length / stride);
  const nccTrace = new Float32Array(traceLen);
  for (let i = 0; i < traceLen; i++) {
    let maxInBucket = 0;
    const end = Math.min(ncc.length, (i + 1) * stride);
    for (let j = i * stride; j < end; j++) {
      if (ncc[j] > maxInBucket) maxInBucket = ncc[j];
    }
    nccTrace[i] = maxInBucket;
  }

  if (peakIdx < 0 || peakVal < syncThreshold) {
    return { packet: null, nccTrace, nccPeak: peakVal, nccPeakIdx: peakIdx };
  }

  const symOrigin = peakIdx + CHIRP_SAMPLES + CHIRP_GUARD_SAMPLES;
  if (symOrigin + 9 * SYMBOL_SAMPLES > filtered.length) {
    return { packet: null, nccTrace, nccPeak: peakVal, nccPeakIdx: peakIdx };
  }

  const diagnostics: SymbolRxDiagnostic[] = [];
  const decodeAt = (k: number): { sym: number; sigP: number; noiseP: number } => {
    const start = symOrigin + k * SYMBOL_SAMPLES;
    const powers: [number, number, number, number] = [
      goertzelPower(filtered, start, SYMBOL_SAMPLES, HOP_FREQUENCIES_HZ[0], SAMPLE_RATE, SYMBOL_ENV),
      goertzelPower(filtered, start, SYMBOL_SAMPLES, HOP_FREQUENCIES_HZ[1], SAMPLE_RATE, SYMBOL_ENV),
      goertzelPower(filtered, start, SYMBOL_SAMPLES, HOP_FREQUENCIES_HZ[2], SAMPLE_RATE, SYMBOL_ENV),
      goertzelPower(filtered, start, SYMBOL_SAMPLES, HOP_FREQUENCIES_HZ[3], SAMPLE_RATE, SYMBOL_ENV),
    ];
    let bestBin = 0;
    for (let b = 1; b < 4; b++) {
      if (powers[b] > powers[bestBin]) bestBin = b;
    }
    const sigP = powers[bestBin];
    const noiseP = (powers[0] + powers[1] + powers[2] + powers[3] - sigP) / 3;
    const decodedSym = (bestBin - k) & 0x03;
    const snrDb = 10 * Math.log10(Math.max(sigP, 1e-14) / Math.max(noiseP, 1e-14));
    diagnostics.push({
      index: k,
      powers,
      detectedBin: bestBin,
      decodedSymbol: decodedSym,
      snrDb,
    });
    return { sym: decodedSym, sigP, noiseP };
  };

  let sigSum = 0;
  let noiseSum = 0;

  // 1. Header (4 symbols)
  const headerSyms: number[] = [];
  for (let k = 0; k < 4; k++) {
    const r = decodeAt(k);
    headerSyms.push(r.sym);
    sigSum += r.sigP;
    noiseSum += r.noiseP;
  }
  const headerByte = symbolsToByte(headerSyms);
  const header = unpackHeader(headerByte);
  if (!header) {
    return { packet: null, nccTrace, nccPeak: peakVal, nccPeakIdx: peakIdx };
  }

  // 2. Payload symbols until SYM_EOF (11)
  const payloadSyms: number[] = [];
  let eofFound = false;
  let k = 4;
  while (k < 4 + 1024 && symOrigin + (k + 1) * SYMBOL_SAMPLES <= filtered.length) {
    const r = decodeAt(k);
    sigSum += r.sigP;
    noiseSum += r.noiseP;
    k++;
    if (r.sym === SYM_EOF) {
      eofFound = true;
      break;
    }
    payloadSyms.push(r.sym);
  }

  if (!eofFound || symOrigin + (k + 4) * SYMBOL_SAMPLES > filtered.length) {
    return { packet: null, nccTrace, nccPeak: peakVal, nccPeakIdx: peakIdx };
  }

  // 3. CRC-8 (4 symbols)
  const crcSyms: number[] = [];
  for (let c = 0; c < 4; c++) {
    const r = decodeAt(k + c);
    crcSyms.push(r.sym);
    sigSum += r.sigP;
    noiseSum += r.noiseP;
  }

  const receivedCrc = symbolsToByte(crcSyms);
  const packedPayload = pack2BitSymbols(payloadSyms);
  const crcBuf = new Uint8Array(1 + packedPayload.length);
  crcBuf[0] = headerByte;
  crcBuf.set(packedPayload, 1);
  const expectedCrc = crc8Smbus(crcBuf);

  const avgSnrDb = 10 * Math.log10(Math.max(sigSum, 1e-14) / Math.max(noiseSum, 1e-14));
  const payloadText = morseSymbolsToText(payloadSyms);

  return {
    packet: {
      id: `pkt-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
      mode: header.mode,
      targetId: header.targetId,
      priority: header.priority,
      payload: payloadText,
      crc8: receivedCrc,
      expectedCrc8: expectedCrc,
      crcValid: receivedCrc === expectedCrc,
      snrDb: avgSnrDb,
      syncConfidence: peakVal,
      syncSampleIndex: peakIdx,
      band: 'ultrasonic',
      rxTrigger: 'continuous',
      syncEpoch: null,
      timestamp: Date.now(),
      symbolDiagnostics: diagnostics,
    },
    nccTrace,
    nccPeak: peakVal,
    nccPeakIdx: peakIdx,
  };
}

export function demodulateHumanMorse(audio: Float32Array): DecodedPacket | null {
  const hop = Math.floor(HUMAN_DOT_SAMPLES / 4); // 800 samples (~16.67 ms)
  if (audio.length < HUMAN_DOT_SAMPLES * 2) return null;

  const powers: number[] = [];
  let peak = 0;
  for (let i = 0; i + hop <= audio.length; i += hop) {
    const p = goertzelPower(audio, i, hop, HUMAN_TONE_HZ, SAMPLE_RATE);
    powers.push(p);
    if (p > peak) peak = p;
  }
  if (peak < 1e-4) return null;

  const threshold = peak * 0.25;
  const runs: Array<{ on: boolean; dots: number }> = [];
  let curState = powers[0] > threshold;
  let curLen = 1;
  for (let i = 1; i < powers.length; i++) {
    const state = powers[i] > threshold;
    if (state === curState) {
      curLen++;
    } else {
      runs.push({ on: curState, dots: (curLen * hop) / HUMAN_DOT_SAMPLES });
      curState = state;
      curLen = 1;
    }
  }
  runs.push({ on: curState, dots: (curLen * hop) / HUMAN_DOT_SAMPLES });

  while (runs.length > 0 && !runs[0].on) runs.shift();
  while (runs.length > 0 && !runs[runs.length - 1].on) runs.pop();
  if (runs.length === 0) return null;

  const out: string[] = [];
  let code = '';
  for (const run of runs) {
    if (run.on) {
      if (run.dots < 0.35) continue;
      code += run.dots >= 2.0 ? '-' : '.';
    } else {
      if (run.dots >= 5.0) {
        if (code) {
          out.push(MORSE_TO_CHAR[code] ?? '?');
          code = '';
        }
        out.push(' ');
      } else if (run.dots >= 2.0) {
        if (code) {
          out.push(MORSE_TO_CHAR[code] ?? '?');
          code = '';
        }
      }
    }
  }
  if (code) out.push(MORSE_TO_CHAR[code] ?? '?');
  const text = out.join('').trim();
  if (!text) return null;

  const sorted = [...powers].sort((a, b) => a - b);
  const median = Math.max(sorted[Math.floor(sorted.length / 2)] ?? 1e-12, 1e-12);

  return {
    id: `morse-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    mode: PacketMode.HUMAN_AUDIBLE_ONLY,
    targetId: 0,
    priority: PacketPriority.HIGH,
    payload: text,
    crc8: 0,
    expectedCrc8: 0,
    crcValid: true,
    snrDb: 10 * Math.log10(peak / median),
    syncConfidence: 1.0,
    syncSampleIndex: 0,
    band: 'audible_900hz',
    rxTrigger: 'continuous',
    syncEpoch: null,
    timestamp: Date.now(),
    symbolDiagnostics: [],
  };
}

export function runLoopbackSimulation(
  encodeOptions: Parameters<typeof encodePacket>[0],
  channel: ChannelParams
): LoopbackResult {
  const encoded = encodePacket(encodeOptions);
  const receivedAudio = simulateAcousticChannel(encoded.waveform, channel);

  if (encodeOptions.mode === PacketMode.HUMAN_AUDIBLE_ONLY) {
    const pkt = demodulateHumanMorse(receivedAudio);
    return {
      encoded,
      receivedAudio,
      decodedPacket: pkt,
      nccTrace: new Float32Array(256),
      nccPeak: 0,
      nccPeakMs: 0,
      symbolErrorCount: 0,
      totalSymbolsCompared: 0,
    };
  }

  const rx = demodulateUltrasonic(receivedAudio);
  let symbolErrors = 0;
  let compared = 0;
  if (rx.packet) {
    compared = Math.min(encoded.symbols.length, rx.packet.symbolDiagnostics.length);
    for (let i = 0; i < compared; i++) {
      if (encoded.symbols[i] !== rx.packet.symbolDiagnostics[i].decodedSymbol) {
        symbolErrors++;
      }
    }
  }

  return {
    encoded,
    receivedAudio,
    decodedPacket: rx.packet,
    nccTrace: rx.nccTrace,
    nccPeak: rx.nccPeak,
    nccPeakMs: rx.nccPeakIdx >= 0 ? (rx.nccPeakIdx / SAMPLE_RATE) * 1000 : 0,
    symbolErrorCount: symbolErrors,
    totalSymbolsCompared: compared,
  };
}

// ---------------------------------------------------------------------------
// High-Resolution Dual-Band Spectrogram Analyzer (for Canvas Waterfall)
// ---------------------------------------------------------------------------

export function computeDualBandSpectrogram(
  audio: Float32Array,
  maxColumns = 240
): DualBandSpectrogram {
  const ultraFreqsHz: number[] = [];
  for (let f = 17_800; f <= 20_200; f += 50) {
    ultraFreqsHz.push(f);
  }
  const humanFreqsHz: number[] = [];
  for (let f = 500; f <= 1_300; f += 50) {
    humanFreqsHz.push(f);
  }

  const winLen = 480; // 10 ms analysis window (100 Hz resolution)
  const win = buildHanningEnvelope(winLen, Math.floor(winLen / 2));

  const usableLen = Math.max(1, audio.length - winLen);
  const timeSteps = Math.min(maxColumns, Math.max(32, Math.floor(usableLen / 160)));
  const hop = Math.max(1, Math.floor(usableLen / timeSteps));

  const ultraBins = ultraFreqsHz.length;
  const humanBins = humanFreqsHz.length;
  const ultraDb = new Float32Array(timeSteps * ultraBins);
  const humanDb = new Float32Array(timeSteps * humanBins);
  const timeAxisMs: number[] = [];

  for (let t = 0; t < timeSteps; t++) {
    const start = Math.min(audio.length - winLen, t * hop);
    timeAxisMs.push(((start + winLen * 0.5) / SAMPLE_RATE) * 1000);

    for (let b = 0; b < ultraBins; b++) {
      const p = goertzelPower(audio, start, winLen, ultraFreqsHz[b], SAMPLE_RATE, win);
      ultraDb[t * ultraBins + b] = 10 * Math.log10(Math.max(p, 1e-10));
    }
    for (let b = 0; b < humanBins; b++) {
      const p = goertzelPower(audio, start, winLen, humanFreqsHz[b], SAMPLE_RATE, win);
      humanDb[t * humanBins + b] = 10 * Math.log10(Math.max(p, 1e-10));
    }
  }

  return {
    timeAxisMs,
    ultraFreqsHz,
    ultraDb,
    humanFreqsHz,
    humanDb,
    timeSteps,
    ultraBins,
    humanBins,
  };
}
