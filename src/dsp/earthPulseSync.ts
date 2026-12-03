/**
 * Infrasound & Earth-Pulse Synchronization Engine (< 20 Hz) — TypeScript Mirror.
 *
 * Mirrors `python/earth_pulse_sync.py` at 100 Hz decimated processing rate so
 * users can simulate 0.20 Hz oceanic microbarom or 7.83 Hz Schumann resonance
 * quadrature PLL lock, inject 12–16 Hz infrasound wake-up beacons, and inspect
 * off-grid duty-cycled ultrasonic wake windows in real time.
 */

export type EarthPulseMode = 'schumann' | 'microbarom';

export interface EarthPulseSimParams {
  pulseMode: EarthPulseMode;
  beaconFreqHz: number; // 12–16 Hz
  driftPpm: number;
  noiseStd: number;
  injectBeacon: boolean;
  seed?: number;
}

export interface EarthPulseWakeEvent {
  source: 'earth_pulse_window' | 'infrasound_beacon';
  timeSec: number;
  windowDurationSec: number;
  syncEpoch: number;
  frequencyHz: number;
  snrDb: number;
  confidence: number;
}

export interface EarthPulseSimResult {
  pulseMode: EarthPulseMode;
  targetFreqHz: number;
  detectedFreqHz: number;
  clockDriftPpm: number;
  phaseLocked: boolean;
  lockConfidence: number;
  ambientSnrDb: number;
  beaconFreqHz: number;
  beaconPeakSnrDb: number;
  beaconDetected: boolean;
  cyclesLocked: number;
  syncEpoch: number;
  durationSec: number;
  sampleRateHz: number;
  rawSignal: Float32Array;
  bandpassedSignal: Float32Array;
  ncoSignal: Float32Array;
  confidenceTrace: Float32Array;
  beaconSnrTrace: Float32Array;
  wakeEvents: EarthPulseWakeEvent[];
}

const PROC_RATE_HZ = 100;

interface BandCfg {
  nominalHz: number;
  qFactor: number;
  loopBwHz: number;
  iqLpfHz: number;
  strideCycles: number;
  windowSec: number;
  simDurationSec: number;
  beaconAtSec: number;
}

const BAND_CONFIGS: Record<EarthPulseMode, BandCfg> = {
  schumann: {
    nominalHz: 7.83,
    qFactor: 3.8,
    loopBwHz: 0.35,
    iqLpfHz: 1.2,
    strideCycles: 36, // ~4.6 s wake cadence for visual demo
    windowSec: 2.2,
    simDurationSec: 12.0,
    beaconAtSec: 7.5,
  },
  microbarom: {
    nominalHz: 0.2,
    qFactor: 1.3,
    loopBwHz: 0.055,
    iqLpfHz: 0.09,
    strideCycles: 2, // 10.0 s wake cadence (2 x 5 s cycles)
    windowSec: 2.5,
    simDurationSec: 24.0,
    beaconAtSec: 15.5,
  },
};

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

function goertzelSub20(
  buf: Float32Array,
  start: number,
  len: number,
  freqHz: number,
  fs: number
): number {
  const omega = (2 * Math.PI * freqHz) / fs;
  const coeff = 2 * Math.cos(omega);
  let sPrev = 0;
  let sPrev2 = 0;
  for (let i = 0; i < len; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (len - 1)));
    const s = (buf[start + i] ?? 0) * w + coeff * sPrev - sPrev2;
    sPrev2 = sPrev;
    sPrev = s;
  }
  const p = sPrev2 * sPrev2 + sPrev * sPrev - coeff * sPrev * sPrev2;
  return Math.max(0, p) / (len * len);
}

export function runEarthPulseSimulation(params: EarthPulseSimParams): EarthPulseSimResult {
  const cfg = BAND_CONFIGS[params.pulseMode];
  const fs = PROC_RATE_HZ;
  const dt = 1 / fs;
  const n = Math.round(cfg.simDurationSec * fs);
  const rand = mulberry32(params.seed ?? 2026);

  const rawSignal = new Float32Array(n);
  const phaseOffset = rand() * 2 * Math.PI;
  const fActual = cfg.nominalHz * (1 + params.driftPpm * 1e-6);

  // 1. Synthesize natural Earth pulse + atmospheric/seismic noise + optional 12-16 Hz wake beacon
  const beaconStart = Math.round(cfg.beaconAtSec * fs);
  const beaconLen = Math.round(1.5 * fs);

  for (let i = 0; i < n; i++) {
    const t = i * dt;
    const fundamental = Math.sin(2 * Math.PI * fActual * t + phaseOffset);
    const wander = 0.14 * Math.sin(2 * Math.PI * 0.03 * t);

    // Box-Muller Gaussian noise
    const u1 = Math.max(1e-7, rand());
    const u2 = rand();
    const gNoise = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2) * params.noiseStd;

    let sample = fundamental + wander + gNoise;

    if (params.injectBeacon && i >= beaconStart && i < beaconStart + beaconLen) {
      const k = i - beaconStart;
      const env = 0.5 * (1 - Math.cos((2 * Math.PI * k) / (beaconLen - 1)));
      sample += 1.35 * env * Math.sin(2 * Math.PI * params.beaconFreqHz * (k * dt));
    }
    rawSignal[i] = sample;
  }

  // 2. Stateful 2nd-order Bandpass biquad centered on cfg.nominalHz
  const w0Bp = (2 * Math.PI * cfg.nominalHz) / fs;
  const alphaBp = Math.sin(w0Bp) / (2 * cfg.qFactor);
  const a0 = 1 + alphaBp;
  const b0 = alphaBp / a0;
  const b1 = 0;
  const b2 = -alphaBp / a0;
  const a1 = (-2 * Math.cos(w0Bp)) / a0;
  const a2 = (1 - alphaBp) / a0;

  const bandpassedSignal = new Float32Array(n);
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;
  for (let i = 0; i < n; i++) {
    const x0 = rawSignal[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    bandpassedSignal[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }

  // 3. Quadrature PI Phase-Locked Loop (PLL)
  const zeta = 0.7071;
  const wn = 2 * Math.PI * cfg.loopBwHz;
  const kp = 2 * zeta * wn;
  const ki = wn * wn * dt;
  const w0 = 2 * Math.PI * cfg.nominalHz;
  const maxDw = 0.015 * w0;
  const iqAlpha = 1 - Math.exp(-2 * Math.PI * cfg.iqLpfHz * dt);
  const powAlpha = Math.min(0.04, iqAlpha);

  const ncoSignal = new Float32Array(n);
  const confidenceTrace = new Float32Array(n);

  let theta = 0;
  let wInt = 0;
  let wInst = w0;
  let iLp = 0;
  let qLp = 0;
  let errVarEma = 1.0;
  let sigPowEma = 1e-6;
  let noisePowEma = 1e-6;
  let cycleCount = 0;
  let cyclesLocked = 0;
  let phaseLocked = false;
  let lockConfidence = 0;
  let ambientSnrDb = 0;
  let lastEpoch = 0;

  const wakeEvents: EarthPulseWakeEvent[] = [];

  for (let i = 0; i < n; i++) {
    const yi = bandpassedSignal[i];
    const xi = rawSignal[i];

    ncoSignal[i] = Math.cos(theta);

    const iMix = 2 * yi * Math.cos(theta);
    const qMix = -2 * yi * Math.sin(theta);
    iLp += iqAlpha * (iMix - iLp);
    qLp += iqAlpha * (qMix - qLp);

    const amp = Math.hypot(iLp, qLp);
    const phaseErr = amp > 1e-6 ? Math.atan2(qLp, iLp) : 0;

    wInt = Math.max(-maxDw, Math.min(maxDw, wInt + ki * phaseErr));
    wInst = w0 + wInt + kp * phaseErr;

    errVarEma += powAlpha * (phaseErr * phaseErr - errVarEma);
    const cohPow = 0.5 * amp * amp;
    sigPowEma += powAlpha * (cohPow - sigPowEma);
    const resNoise = Math.max(1e-9, (xi - yi) * (xi - yi));
    noisePowEma += powAlpha * (resNoise - noisePowEma);

    const rmsErr = Math.sqrt(Math.max(errVarEma, 1e-9));
    const phaseScore = Math.exp(-rmsErr * 2.1);
    ambientSnrDb = 10 * Math.log10(Math.max(sigPowEma / Math.max(noisePowEma, 1e-9), 1e-6));
    const snrScore = Math.min(1, Math.max(0, (ambientSnrDb + 8) / 14));
    lockConfidence = Math.max(0, Math.min(1, phaseScore * snrScore));
    phaseLocked = lockConfidence >= 0.5 && cycleCount >= 2;
    confidenceTrace[i] = lockConfidence;

    let nextTheta = theta + wInst * dt;
    if (nextTheta >= 2 * Math.PI) {
      nextTheta -= 2 * Math.PI;
      cycleCount++;
      if (phaseLocked) {
        cyclesLocked++;
        if (cycleCount % cfg.strideCycles === 0) {
          lastEpoch = Math.floor(cycleCount / cfg.strideCycles);
          wakeEvents.push({
            source: 'earth_pulse_window',
            timeSec: i * dt,
            windowDurationSec: cfg.windowSec,
            syncEpoch: lastEpoch,
            frequencyHz: (w0 + wInt) / (2 * Math.PI),
            snrDb: ambientSnrDb,
            confidence: lockConfidence,
          });
        }
      }
    } else if (nextTheta < 0) {
      nextTheta += 2 * Math.PI;
    }
    theta = nextTheta;
  }

  // 4. Sliding Matched-Window Goertzel Infrasound Wake-Up Beacon Detector (12–16 Hz)
  const detWin = fs; // 1.0 s (100 samples)
  const hop = 10; // 0.1 s step
  const traceSteps = Math.max(1, Math.floor((n - detWin) / hop));
  const beaconSnrTrace = new Float32Array(traceSteps);
  let beaconPeakSnrDb = -20;
  let beaconDetected = false;
  let lastBeaconTriggerSec = -99;

  for (let s = 0; s < traceSteps; s++) {
    const start = s * hop;
    const pSig = goertzelSub20(rawSignal, start, detWin, params.beaconFreqHz, fs);
    const pLow = goertzelSub20(rawSignal, start, detWin, params.beaconFreqHz - 3.5, fs);
    const pHigh = goertzelSub20(rawSignal, start, detWin, params.beaconFreqHz + 3.5, fs);
    const floor = Math.max(0.5 * (pLow + pHigh), 1e-10);
    const snr = 10 * Math.log10(Math.max(pSig, 1e-12) / floor);
    beaconSnrTrace[s] = snr;
    if (snr > beaconPeakSnrDb) beaconPeakSnrDb = snr;

    const tSec = (start + detWin) * dt;
    if (snr >= 8.5 && tSec - lastBeaconTriggerSec >= 2.5) {
      lastBeaconTriggerSec = tSec;
      beaconDetected = true;
      wakeEvents.push({
        source: 'infrasound_beacon',
        timeSec: tSec,
        windowDurationSec: 3.0,
        syncEpoch: Math.max(1, lastEpoch || cycleCount),
        frequencyHz: params.beaconFreqHz,
        snrDb: snr,
        confidence: Math.min(1, Math.max(0, (snr - 2) / 10)),
      });
    }
  }

  wakeEvents.sort((a, b) => a.timeSec - b.timeSec);
  const detectedFreqHz = (w0 + wInt) / (2 * Math.PI);
  const clockDriftPpm = ((detectedFreqHz - cfg.nominalHz) / cfg.nominalHz) * 1e6;

  return {
    pulseMode: params.pulseMode,
    targetFreqHz: cfg.nominalHz,
    detectedFreqHz,
    clockDriftPpm,
    phaseLocked,
    lockConfidence,
    ambientSnrDb,
    beaconFreqHz: params.beaconFreqHz,
    beaconPeakSnrDb,
    beaconDetected,
    cyclesLocked,
    syncEpoch: Math.max(1, lastEpoch),
    durationSec: cfg.simDurationSec,
    sampleRateHz: fs,
    rawSignal,
    bandpassedSignal,
    ncoSignal,
    confidenceTrace,
    beaconSnrTrace,
    wakeEvents,
  };
}
