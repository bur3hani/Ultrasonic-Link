import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Cpu,
  Play,
  Power,
  Radio,
  RefreshCw,
  Square,
  Volume2,
  Waves,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  ChannelParams,
  DecodedPacket,
  PacketMode,
  PacketPriority,
  runLoopbackSimulation,
  RxTriggerSource,
} from '../dsp/acousticModem';
import {
  EarthPulseMode,
  EarthPulseSimResult,
} from '../dsp/earthPulseSync';
import { webAudioEngine } from '../dsp/webAudioEngine';

interface EarthPulseViewProps {
  pulseMode: EarthPulseMode;
  onPulseModeChange: (mode: EarthPulseMode) => void;
  offgridDutyCycle: boolean;
  wakeOnInfrasound: boolean;
  onToggleDutyCycle: (enabled: boolean, wakeOnInfrasound: boolean) => void;
  simResult: EarthPulseSimResult;
  beaconFreqHz: number;
  onBeaconFreqChange: (hz: number) => void;
  driftPpm: number;
  onDriftPpmChange: (ppm: number) => void;
  noiseStd: number;
  onNoiseStdChange: (std: number) => void;
  injectBeacon: boolean;
  onInjectBeaconChange: (val: boolean) => void;
  onReseedEarthSim: () => void;
  channelParams: ChannelParams;
  onHandoffPacket: (pkt: DecodedPacket) => void;
  onInspectInWorkbench: (payload: string, targetId: number) => void;
}

interface HandoffRun {
  id: number;
  ok: boolean;
  timestamp: string;
  triggerSource: RxTriggerSource;
  syncEpoch: number;
  txPayload: string;
  rxPayload: string | null;
  crc8: number;
  snrDb: number;
  nccPeak: number;
  durationMs: number;
  symbolCount: number;
  waveform: Float32Array;
  errorReason?: string;
}

export const EarthPulseView: React.FC<EarthPulseViewProps> = ({
  pulseMode,
  onPulseModeChange,
  offgridDutyCycle,
  wakeOnInfrasound,
  onToggleDutyCycle,
  simResult,
  beaconFreqHz,
  onBeaconFreqChange,
  driftPpm,
  onDriftPpmChange,
  noiseStd,
  onNoiseStdChange,
  injectBeacon,
  onInjectBeaconChange,
  onReseedEarthSim,
  channelParams,
  onHandoffPacket,
  onInspectInWorkbench,
}) => {
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pllCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const handoffCardRef = useRef<HTMLDivElement | null>(null);

  const [playOnHandoff, setPlayOnHandoff] = useState<boolean>(false);
  const [isPlayingBurst, setIsPlayingBurst] = useState<boolean>(false);
  const [handoffCount, setHandoffCount] = useState<number>(0);
  const [handoffHistory, setHandoffHistory] = useState<HandoffRun[]>([]);

  const latestHandoff = handoffHistory[0] ?? null;

  // Draw <20 Hz Earth-Pulse Raw vs. Bandpassed + PLL NCO waveform canvas
  useEffect(() => {
    const canvas = waveCanvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(320, Math.floor(rect.width));
    const height = Math.max(210, Math.floor(rect.height));
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    ctx.fillStyle = '#07090E';
    ctx.fillRect(0, 0, width, height);

    const left = 52;
    const right = 16;
    const top = 22;
    const bottom = 26;
    const plotW = width - left - right;
    const plotH = height - top - bottom;
    const midY = top + plotH / 2;

    // Shaded Wake-Up Listening Windows
    for (const ev of simResult.wakeEvents) {
      const x1 = left + (ev.timeSec / simResult.durationSec) * plotW;
      const x2 =
        left +
        (Math.min(simResult.durationSec, ev.timeSec + ev.windowDurationSec) /
          simResult.durationSec) *
          plotW;
      ctx.fillStyle =
        ev.source === 'infrasound_beacon'
          ? 'rgba(245, 158, 11, 0.16)'
          : 'rgba(16, 185, 129, 0.14)';
      ctx.fillRect(x1, top, Math.max(3, x2 - x1), plotH);

      ctx.strokeStyle =
        ev.source === 'infrasound_beacon'
          ? 'rgba(245, 158, 11, 0.75)'
          : 'rgba(16, 185, 129, 0.75)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x1, top);
      ctx.lineTo(x1, top + plotH);
      ctx.stroke();
    }

    // Horizontal grid
    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = top + (plotH * i) / 4;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(left + plotW, y);
      ctx.stroke();
    }

    const drawSeries = (arr: Float32Array, color: string, lineWidth: number, scale: number) => {
      const n = arr.length;
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      const step = Math.max(1, Math.floor(n / plotW));
      for (let i = 0; i < n; i += step) {
        const x = left + (i / (n - 1)) * plotW;
        const v = Math.max(-1.1, Math.min(1.1, arr[i] / scale));
        const y = midY - v * (plotH * 0.44);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };

    drawSeries(simResult.rawSignal, 'rgba(148, 163, 184, 0.35)', 1, 2.4);
    drawSeries(simResult.bandpassedSignal, '#06B6D4', 1.6, 1.5);
    drawSeries(simResult.ncoSignal, 'rgba(245, 158, 11, 0.75)', 1.2, 1.4);

    // Axis labels
    ctx.font = '400 10px "IBM Plex Mono", monospace';
    ctx.fillStyle = '#64748B';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText('+2.0', left - 8, top);
    ctx.fillText('0.0', left - 8, midY);
    ctx.fillText('-2.0', left - 8, top + plotH);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i <= 6; i++) {
      const frac = i / 6;
      const x = left + frac * plotW;
      ctx.fillText(`${(frac * simResult.durationSec).toFixed(1)}s`, x, top + plotH + 7);
    }

    // Legend
    ctx.textAlign = 'left';
    ctx.fillStyle = '#94A3B8';
    ctx.fillText('Raw Sensor', left + 6, 8);
    ctx.fillStyle = '#06B6D4';
    ctx.fillText('Bandpass Earth-Pulse', left + 86, 8);
    ctx.fillStyle = '#F59E0B';
    ctx.fillText('PLL NCO Lock', left + 226, 8);
    ctx.fillStyle = '#10B981';
    ctx.fillText('Shaded = 48 kHz Wake Windows', left + 324, 8);
  }, [simResult]);

  // Draw PLL Confidence & 12-16 Hz Beacon SNR Convergence
  useEffect(() => {
    const canvas = pllCanvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(320, Math.floor(rect.width));
    const height = Math.max(165, Math.floor(rect.height));
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    ctx.fillStyle = '#07090E';
    ctx.fillRect(0, 0, width, height);

    const left = 52;
    const right = 16;
    const top = 22;
    const bottom = 24;
    const plotW = width - left - right;
    const plotH = height - top - bottom;

    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = top + (plotH * i) / 4;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(left + plotW, y);
      ctx.stroke();
    }

    // Lock threshold line (0.50)
    const lockY = top + plotH * 0.5;
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(16, 185, 129, 0.5)';
    ctx.beginPath();
    ctx.moveTo(left, lockY);
    ctx.lineTo(left + plotW, lockY);
    ctx.stroke();
    ctx.restore();

    // PLL Confidence curve (0..1)
    const conf = simResult.confidenceTrace;
    ctx.strokeStyle = '#10B981';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    const step = Math.max(1, Math.floor(conf.length / plotW));
    for (let i = 0; i < conf.length; i += step) {
      const x = left + (i / (conf.length - 1)) * plotW;
      const y = top + plotH * (1 - Math.max(0, Math.min(1, conf[i])));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Beacon SNR trace (mapped -5..25 dB -> 0..1)
    const bTrace = simResult.beaconSnrTrace;
    if (bTrace.length > 1) {
      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < bTrace.length; i++) {
        const x = left + (i / (bTrace.length - 1)) * plotW;
        const norm = Math.max(0, Math.min(1, (bTrace[i] + 5) / 30));
        const y = top + plotH * (1 - norm);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    ctx.font = '400 10px "IBM Plex Mono", monospace';
    ctx.fillStyle = '#64748B';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText('1.0', left - 8, top);
    ctx.fillText('0.5', left - 8, lockY);
    ctx.fillText('0.0', left - 8, top + plotH);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#10B981';
    ctx.fillText('PLL Lock Confidence (0–1)', left + 6, 9);
    ctx.fillStyle = '#F59E0B';
    ctx.fillText(`${beaconFreqHz.toFixed(1)} Hz Wake Beacon SNR`, left + 185, 9);
  }, [simResult, beaconFreqHz]);

  const handlePlayHandoffWaveform = async (waveform: Float32Array) => {
    if (isPlayingBurst) {
      webAudioEngine.stopPlayback();
      setIsPlayingBurst(false);
      return;
    }
    setIsPlayingBurst(true);
    try {
      await webAudioEngine.playWaveform(waveform, undefined, () => {
        setIsPlayingBurst(false);
      });
    } catch {
      setIsPlayingBurst(false);
    }
  };

  const handleRunWakeHandoff = () => {
    const nextRunNumber = handoffCount + 1;
    setHandoffCount(nextRunNumber);

    const activeEvent =
      simResult.wakeEvents.find((e) => e.source === 'infrasound_beacon') ??
      simResult.wakeEvents[0];
    const epoch = (activeEvent?.syncEpoch ?? simResult.syncEpoch) + (nextRunNumber - 1);
    const triggerSource: RxTriggerSource = activeEvent?.source ?? 'earth_pulse_window';
    const txPayload = `{"HND":"LOCK","EP":${epoch},"PPM":${Math.round(simResult.clockDriftPpm)},"MS":120}`;

    const res = runLoopbackSimulation(
      {
        payload: txPayload,
        targetId: 3,
        mode: PacketMode.SYNC_BEACON,
        priority: PacketPriority.HIGH,
      },
      { ...channelParams, seed: (Date.now() + nextRunNumber * 97) & 0xffff }
    );

    const decoded = res.decodedPacket;
    const isOk = Boolean(decoded && decoded.crcValid && decoded.mode === PacketMode.SYNC_BEACON);

    const runEntry: HandoffRun = {
      id: Date.now() + nextRunNumber,
      ok: isOk,
      timestamp: new Date().toLocaleTimeString(),
      triggerSource,
      syncEpoch: epoch,
      txPayload,
      rxPayload: decoded ? decoded.payload : null,
      crc8: decoded ? decoded.crc8 : res.encoded.crc8,
      snrDb: decoded ? decoded.snrDb : 0,
      nccPeak: res.nccPeak,
      durationMs: res.encoded.durationMs,
      symbolCount: res.encoded.symbols.length,
      waveform: res.encoded.waveform,
      errorReason: isOk
        ? undefined
        : decoded
        ? `CRC-8 mismatch (got 0x${decoded.crc8.toString(16).toUpperCase().padStart(2, '0')}, expected 0x${decoded.expectedCrc8.toString(16).toUpperCase().padStart(2, '0')}) at ${channelParams.snrDb} dB channel SNR`
        : `Sync Chirp NCC (${res.nccPeak.toFixed(3)}) below wake threshold under current DSP Workbench channel SNR (${channelParams.snrDb} dB)`,
    };

    setHandoffHistory((prev) => [runEntry, ...prev.slice(0, 5)]);

    if (isOk && decoded) {
      const tagged: DecodedPacket = {
        ...decoded,
        rxTrigger: triggerSource,
        syncEpoch: epoch,
      };
      onHandoffPacket(tagged);
    }

    if (playOnHandoff) {
      void handlePlayHandoffWaveform(res.encoded.waveform);
    }

    // Bring handoff verification panel into view smoothly if scrolled above
    handoffCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const activeWakeSec = simResult.wakeEvents.reduce(
    (sum, ev) => sum + Math.min(ev.windowDurationSec, simResult.durationSec - ev.timeSec),
    0
  );
  const dutyPercent = Math.min(100, (activeWakeSec / simResult.durationSec) * 100);
  const sleepSavings = Math.max(0, 100 - dutyPercent);

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-slate-900 via-slate-900/95 to-slate-900 border border-slate-800/80 rounded-2xl p-6 shadow-xl flex flex-col lg:flex-row lg:items-center justify-between gap-5">
        <div className="space-y-1.5 max-w-2xl">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold">
            <Waves className="w-3.5 h-3.5" />
            <span>Tri-Band Off-Grid Layer · &lt; 20 Hz Synchronization</span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-white">
            Infrasound &amp; Earth-Pulse Phase-Locked Loop
          </h1>
          <p className="text-sm text-slate-300">
            Lock onto ambient 0.20 Hz oceanic microbaroms or 7.83 Hz Schumann resonances as a
            GPS-free shared clock, keeping the 48 kHz ultrasonic receiver asleep until a synchronized
            epoch or 12–16 Hz wake-up beacon fires.
          </p>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 shrink-0">
          <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3 text-center">
            <div className="text-[10px] font-mono text-slate-400 uppercase">PLL Status</div>
            <div
              className={`text-sm font-bold font-mono mt-1 ${
                simResult.phaseLocked ? 'text-emerald-400' : 'text-amber-400'
              }`}
            >
              {simResult.phaseLocked ? 'LOCKED' : 'ACQUIRING'}
            </div>
          </div>
          <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3 text-center">
            <div className="text-[10px] font-mono text-slate-400 uppercase">Est. Drift</div>
            <div className="text-sm font-bold font-mono tabular-nums text-cyan-300 mt-1">
              {simResult.clockDriftPpm >= 0 ? '+' : ''}
              {simResult.clockDriftPpm.toFixed(0)} ppm
            </div>
          </div>
          <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3 text-center">
            <div className="text-[10px] font-mono text-slate-400 uppercase">Beacon Peak</div>
            <div className="text-sm font-bold font-mono tabular-nums text-amber-300 mt-1">
              {simResult.beaconPeakSnrDb.toFixed(1)} dB
            </div>
          </div>
          <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3 text-center">
            <div className="text-[10px] font-mono text-slate-400 uppercase">48k RX Sleep</div>
            <div className="text-sm font-bold font-mono tabular-nums text-teal-300 mt-1">
              {offgridDutyCycle ? `${sleepSavings.toFixed(0)}%` : '0% (Cont.)'}
            </div>
          </div>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Controls */}
        <aside className="lg:col-span-4 xl:col-span-3 bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 space-y-5 shadow-xl">
          <div className="space-y-3">
            <div className="text-xs font-bold text-slate-300 uppercase tracking-wider">
              Off-Grid Duty-Cycle Power
            </div>
            <button
              type="button"
              onClick={() => onToggleDutyCycle(!offgridDutyCycle, wakeOnInfrasound)}
              className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl border text-xs font-semibold transition-all ${
                offgridDutyCycle
                  ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                  : 'bg-slate-950 border-slate-800 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <span className="flex items-center gap-2">
                <Power className="w-3.5 h-3.5" />
                <span>Off-Grid Duty Cycle</span>
              </span>
              <span className="font-mono">{offgridDutyCycle ? 'ON' : 'OFF'}</span>
            </button>

            <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={wakeOnInfrasound}
                onChange={(e) => onToggleDutyCycle(offgridDutyCycle, e.target.checked)}
                className="accent-amber-400 w-3.5 h-3.5"
              />
              <span>Wake 48 kHz RX on 12–16 Hz beacon</span>
            </label>
          </div>

          <div className="space-y-3 pt-4 border-t border-slate-800/80">
            <div className="text-xs font-bold text-slate-300 uppercase tracking-wider">
              Ambient Earth-Pulse Band
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onPulseModeChange('schumann')}
                className={`px-3 py-2 text-xs font-semibold rounded-xl border transition-all ${
                  pulseMode === 'schumann'
                    ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                <div>7.83 Hz</div>
                <div className="text-[10px] font-mono opacity-80">Schumann</div>
              </button>
              <button
                type="button"
                onClick={() => onPulseModeChange('microbarom')}
                className={`px-3 py-2 text-xs font-semibold rounded-xl border transition-all ${
                  pulseMode === 'microbarom'
                    ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                <div>0.20 Hz</div>
                <div className="text-[10px] font-mono opacity-80">Microbarom</div>
              </button>
            </div>
          </div>

          <div className="space-y-4 pt-4 border-t border-slate-800/80">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-300 uppercase tracking-wider">
                Sensor Simulation
              </span>
              <button
                type="button"
                onClick={onReseedEarthSim}
                className="flex items-center gap-1 text-[11px] font-mono text-cyan-400 hover:text-cyan-300 transition-colors"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Re-seed</span>
              </button>
            </div>

            <div>
              <div className="flex justify-between text-xs font-mono mb-1">
                <span className="text-slate-400">Wake Beacon Carrier</span>
                <span className="text-amber-300 tabular-nums">{beaconFreqHz.toFixed(1)} Hz</span>
              </div>
              <input
                type="range"
                min={12}
                max={16}
                step={0.5}
                value={beaconFreqHz}
                onChange={(e) => onBeaconFreqChange(Number(e.target.value))}
                className="w-full accent-amber-400 cursor-pointer"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs font-mono mb-1">
                <span className="text-slate-400">Local Clock Drift</span>
                <span className="text-slate-200 tabular-nums">
                  {driftPpm >= 0 ? '+' : ''}
                  {driftPpm} ppm
                </span>
              </div>
              <input
                type="range"
                min={-600}
                max={600}
                step={20}
                value={driftPpm}
                onChange={(e) => onDriftPpmChange(Number(e.target.value))}
                className="w-full accent-cyan-400 cursor-pointer"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs font-mono mb-1">
                <span className="text-slate-400">Atmospheric Noise σ</span>
                <span className="text-slate-200 tabular-nums">{noiseStd.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0.05}
                max={0.85}
                step={0.05}
                value={noiseStd}
                onChange={(e) => onNoiseStdChange(Number(e.target.value))}
                className="w-full accent-cyan-400 cursor-pointer"
              />
            </div>

            <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={injectBeacon}
                onChange={(e) => onInjectBeaconChange(e.target.checked)}
                className="accent-amber-400 w-3.5 h-3.5"
              />
              <span>Inject 1.5 s infrasound wake burst</span>
            </label>
          </div>

          {/* Execute Ultrasonic Handoff Action & Immediate Feedback */}
          <div className="pt-4 border-t border-slate-800/80 space-y-2.5">
            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={playOnHandoff}
                onChange={(e) => setPlayOnHandoff(e.target.checked)}
                className="accent-cyan-400 w-3.5 h-3.5"
              />
              <Volume2 className="w-3.5 h-3.5 text-cyan-400" />
              <span>Play 48 kHz burst on trigger</span>
            </label>

            <button
              type="button"
              onClick={handleRunWakeHandoff}
              className="w-full flex items-center justify-center gap-2 px-4 py-3 text-xs font-bold bg-gradient-to-r from-amber-400 via-teal-400 to-cyan-400 hover:opacity-95 active:scale-[0.99] text-slate-950 rounded-xl shadow-lg shadow-cyan-500/20 transition-all cursor-pointer"
            >
              <Zap className="w-4 h-4" />
              <span>Execute Ultrasonic Handoff (Mode 00)</span>
            </button>

            {latestHandoff ? (
              <div
                className={`rounded-xl p-3 text-[11px] font-mono border space-y-1 ${
                  latestHandoff.ok
                    ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-200'
                    : 'bg-rose-500/10 border-rose-500/40 text-rose-200'
                }`}
              >
                <div className="flex items-center justify-between font-semibold">
                  <span className="flex items-center gap-1.5">
                    {latestHandoff.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-rose-400" />
                    )}
                    <span>
                      {latestHandoff.ok
                        ? `Handoff #${handoffCount} Verified`
                        : `Handoff #${handoffCount} Rejected`}
                    </span>
                  </span>
                  <span className="text-[10px] opacity-80 tabular-nums">
                    {latestHandoff.timestamp}
                  </span>
                </div>
                {latestHandoff.ok ? (
                  <div className="text-[10px] text-emerald-300/90 tabular-nums">
                    CRC 0x{latestHandoff.crc8.toString(16).toUpperCase().padStart(2, '0')} · SNR{' '}
                    {latestHandoff.snrDb.toFixed(1)} dB · Added to MCP Inbox
                  </div>
                ) : (
                  <div className="text-[10px] text-rose-300/90">{latestHandoff.errorReason}</div>
                )}
              </div>
            ) : (
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Wakes the 48 kHz ultrasonic receiver, encodes &amp; demodulates a Mode 00{' '}
                <span className="font-mono text-cyan-300">SYNC_BEACON</span> frame through the
                simulated room echo channel, and logs it into the MCP inbox.
              </p>
            )}
          </div>
        </aside>

        {/* Right Visualizations */}
        <section className="lg:col-span-8 xl:col-span-9 space-y-5">
          {/* Sub-20 Hz Waveform + Wake Windows */}
          <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 shadow-xl space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-white flex items-center gap-2">
                  <Activity className="w-4 h-4 text-cyan-400" />
                  <span>Decimated 100 Hz Sensor Stream &amp; Wake Windows</span>
                </h2>
                <p className="text-xs text-slate-400">
                  Stateful 2nd-order Butterworth bandpass + quadrature PI PLL tracking{' '}
                  {simResult.targetFreqHz.toFixed(2)} Hz Earth pulse.
                </p>
              </div>
              <span className="text-xs font-mono tabular-nums text-cyan-300 bg-cyan-500/10 px-3 py-1 rounded-full border border-cyan-500/20">
                Detected {simResult.detectedFreqHz.toFixed(4)} Hz · Conf{' '}
                {(simResult.lockConfidence * 100).toFixed(0)}%
              </span>
            </div>
            <div className="w-full h-[220px] rounded-xl overflow-hidden border border-slate-800">
              <canvas ref={waveCanvasRef} className="w-full h-full block" />
            </div>
          </div>

          {/* PLL Lock & Beacon SNR */}
          <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 shadow-xl space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-white flex items-center gap-2">
                <Radio className="w-4 h-4 text-amber-400" />
                <span>PLL Lock Convergence &amp; 12–16 Hz Goertzel Beacon Detector</span>
              </h2>
              <span className="text-xs font-mono text-slate-400 tabular-nums">
                {simResult.wakeEvents.length} wake triggers fired
              </span>
            </div>
            <div className="w-full h-[170px] rounded-xl overflow-hidden border border-slate-800">
              <canvas ref={pllCanvasRef} className="w-full h-full block" />
            </div>
          </div>

          {/* Wake Events & Last Mode 00 Handoff Verification */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
            <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 shadow-xl">
              <h3 className="text-sm font-bold text-white mb-3">
                Triggered 48 kHz Wake Events
              </h3>
              {simResult.wakeEvents.length === 0 ? (
                <div className="text-xs text-slate-500 py-6 text-center">
                  No wake events triggered under current noise settings.
                </div>
              ) : (
                <div className="space-y-2 max-h-[240px] overflow-y-auto pr-1">
                  {simResult.wakeEvents.map((ev, idx) => (
                    <div
                      key={`${ev.source}-${idx}`}
                      className="flex items-center justify-between bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-xs font-mono tabular-nums"
                    >
                      <div>
                        <span
                          className={
                            ev.source === 'infrasound_beacon'
                              ? 'text-amber-300 font-semibold'
                              : 'text-emerald-300 font-semibold'
                          }
                        >
                          {ev.source}
                        </span>
                        <div className="text-[11px] text-slate-500">
                          t = {ev.timeSec.toFixed(2)}s · epoch #{ev.syncEpoch}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-slate-200">{ev.frequencyHz.toFixed(2)} Hz</div>
                        <div className="text-[11px] text-slate-400">
                          SNR {ev.snrDb.toFixed(1)} dB
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div
              ref={handoffCardRef}
              className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 shadow-xl flex flex-col justify-between space-y-3"
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Cpu className="w-4 h-4 text-teal-400" />
                    <span>Ultrasonic Mode 00 Handoff &amp; Bridge</span>
                  </h3>
                  {handoffCount > 0 && (
                    <span className="text-[11px] font-mono tabular-nums text-cyan-300">
                      {handoffCount} {handoffCount === 1 ? 'run' : 'runs'}
                    </span>
                  )}
                </div>

                {latestHandoff ? (
                  <div
                    className={`bg-slate-950 rounded-xl p-3.5 text-xs font-mono space-y-2 border ${
                      latestHandoff.ok ? 'border-emerald-500/40' : 'border-rose-500/40'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={
                          latestHandoff.ok
                            ? 'text-emerald-300 font-semibold'
                            : 'text-rose-300 font-semibold'
                        }
                      >
                        {latestHandoff.ok
                          ? `● SYNC_BEACON Verified (CRC 0x${latestHandoff.crc8
                              .toString(16)
                              .toUpperCase()
                              .padStart(2, '0')})`
                          : '✖ SYNC_BEACON Decode Failed'}
                      </span>
                      <span className="text-[10px] text-slate-500 tabular-nums">
                        {latestHandoff.timestamp}
                      </span>
                    </div>

                    <div className="text-slate-100 break-all">
                      {latestHandoff.rxPayload ?? latestHandoff.txPayload}
                    </div>

                    <div className="text-[11px] text-slate-400 tabular-nums">
                      Trigger: {latestHandoff.triggerSource} · Epoch #{latestHandoff.syncEpoch} ·
                      NCC {latestHandoff.nccPeak.toFixed(3)} · SNR{' '}
                      {latestHandoff.snrDb.toFixed(1)} dB · {latestHandoff.durationMs.toFixed(0)} ms
                    </div>

                    {latestHandoff.errorReason && (
                      <div className="text-[11px] text-rose-300">{latestHandoff.errorReason}</div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => handlePlayHandoffWaveform(latestHandoff.waveform)}
                        className="flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 rounded-lg transition-colors whitespace-nowrap"
                      >
                        {isPlayingBurst ? (
                          <>
                            <Square className="w-3 h-3 fill-current text-rose-400" />
                            <span>Stop Burst</span>
                          </>
                        ) : (
                          <>
                            <Play className="w-3 h-3 fill-current text-cyan-400" />
                            <span>Play 48 kHz Burst</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => onInspectInWorkbench(latestHandoff.txPayload, 3)}
                        className="flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 border border-cyan-500/40 rounded-lg transition-colors whitespace-nowrap"
                      >
                        <span>Inspect in DSP Workbench</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 text-xs text-slate-400">
                    Click{' '}
                    <span className="text-cyan-300 font-semibold">
                      Execute Ultrasonic Handoff (Mode 00)
                    </span>{' '}
                    to wake the 48 kHz 4-MFSK receiver and verify a Mode 00{' '}
                    <span className="font-mono">SYNC_BEACON</span> frame through the simulated room
                    echo channel.
                  </div>
                )}

                {handoffHistory.length > 1 && (
                  <div className="space-y-1">
                    <div className="text-[10px] font-mono text-slate-500 uppercase">
                      Recent Handoffs
                    </div>
                    {handoffHistory.slice(1, 4).map((run) => (
                      <div
                        key={run.id}
                        className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400 bg-slate-950/70 border border-slate-800/70 rounded-lg px-2.5 py-1.5"
                      >
                        <span className={run.ok ? 'text-emerald-400' : 'text-rose-400'}>
                          {run.ok ? 'PASS' : 'FAIL'} · EP#{run.syncEpoch} · {run.triggerSource}
                        </span>
                        <span>
                          {run.snrDb.toFixed(1)} dB · {run.timestamp}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-[11px] font-mono text-slate-400 space-y-1">
                <div className="text-slate-200 font-semibold">
                  Hardware Sensor Bridge (ESP32 / RPi)
                </div>
                <div>UDP JSON : {'{"samples": [0.12, 0.19, ...]} -> 127.0.0.1:9420'}</div>
                <div>Serial   : /dev/ttyUSB0 @ 115200 baud (BMP388 / Geophone ADC)</div>
                <div>I2C Hook : HardwareSensorBridge(transport=I2C_CALLBACK)</div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
