import React, { useEffect, useMemo, useState } from 'react';
import { Mic, MicOff, Play, RefreshCw, Square, Volume2, Code, Radio, Zap, Cpu, ArrowUpRight, Terminal, Check, Copy, Waves } from 'lucide-react';
import {
  ChannelParams,
  computeDualBandSpectrogram,
  DecodedPacket,
  demodulateUltrasonic,
  LoopbackResult,
  MODE_LABELS,
  PacketMode,
  PacketPriority,
  PRIORITY_LABELS,
  runLoopbackSimulation,
} from './dsp/acousticModem';
import { EarthPulseMode, runEarthPulseSimulation } from './dsp/earthPulseSync';
import { webAudioEngine } from './dsp/webAudioEngine';
import { downloadAllAsSetupScript } from './data/pythonSources';
import { SpectrogramCanvas } from './components/SpectrogramCanvas';
import { SignalScopePanel } from './components/SignalScopePanel';
import { EarthPulseView } from './components/EarthPulseView';
import { McpConsoleView } from './components/McpConsoleView';
import { ProtocolSpecView } from './components/ProtocolSpecView';
import { PythonCodeView } from './components/PythonCodeView';

type AppTab = 'workbench' | 'earth_pulse' | 'mcp' | 'spec' | 'python' | 'api';

interface Preset {
  label: string;
  mode: PacketMode;
  targetId: number;
  priority: PacketPriority;
  payload: string;
}

const PRESETS: Preset[] = [
  {
    label: 'M2M JSON Ping',
    mode: PacketMode.SILENT_M2M,
    targetId: 3,
    priority: PacketPriority.NORMAL,
    payload: '{"CMD":"PING","ID":3}',
  },
  {
    label: 'Dual-Band Alert',
    mode: PacketMode.HUMAN_ALERT_M2M,
    targetId: 0,
    priority: PacketPriority.CRITICAL,
    payload: 'ALERT TEMP 92C',
  },
  {
    label: 'Human SOS (900 Hz)',
    mode: PacketMode.HUMAN_AUDIBLE_ONLY,
    targetId: 0,
    priority: PacketPriority.HIGH,
    payload: 'SOS LAB 04',
  },
  {
    label: 'Wake Handoff (00)',
    mode: PacketMode.SYNC_BEACON,
    targetId: 3,
    priority: PacketPriority.HIGH,
    payload: '{"HND":"LOCK","EP":4,"MS":120}',
  },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('workbench');

  // Packet Composer State
  const [mode, setMode] = useState<PacketMode>(PacketMode.HUMAN_ALERT_M2M);
  const [targetId, setTargetId] = useState<number>(3);
  const [priority, setPriority] = useState<PacketPriority>(PacketPriority.HIGH);
  const [payload, setPayload] = useState<string>('ALERT TEMP 92C');

  // Acoustic Channel Simulation Parameters
  const [echoDelayMs, setEchoDelayMs] = useState<number>(12.5);
  const [echoGain, setEchoGain] = useState<number>(0.42);
  const [snrDb, setSnrDb] = useState<number>(12.0);
  const [seed, setSeed] = useState<number>(101);
  const [playTrack, setPlayTrack] = useState<'rx' | 'tx'>('tx');

  // Interactive Selection & Audio State
  const [selectedSymbolIdx, setSelectedSymbolIdx] = useState<number | null>(null);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playProgress, setPlayProgress] = useState<number | null>(null);

  // Live Hardware Microphone Capture State
  const [micActive, setMicActive] = useState<boolean>(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [micRms, setMicRms] = useState<number>(0);

  // Shared Decoded Packet Inbox
  const [inbox, setInbox] = useState<DecodedPacket[]>([]);
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  // Earth-Pulse & Off-Grid Duty-Cycle State (< 20 Hz Layer)
  const [pulseMode, setPulseMode] = useState<EarthPulseMode>('schumann');
  const [offgridDutyCycle, setOffgridDutyCycle] = useState<boolean>(true);
  const [wakeOnInfrasound, setWakeOnInfrasound] = useState<boolean>(true);
  const [beaconFreqHz, setBeaconFreqHz] = useState<number>(14.0);
  const [driftPpm, setDriftPpm] = useState<number>(180);
  const [earthNoiseStd, setEarthNoiseStd] = useState<number>(0.25);
  const [injectBeacon, setInjectBeacon] = useState<boolean>(true);
  const [earthSimSeed, setEarthSimSeed] = useState<number>(2026);

  const earthPulseSim = useMemo(
    () =>
      runEarthPulseSimulation({
        pulseMode,
        beaconFreqHz,
        driftPpm,
        noiseStd: earthNoiseStd,
        injectBeacon,
        seed: earthSimSeed,
      }),
    [pulseMode, beaconFreqHz, driftPpm, earthNoiseStd, injectBeacon, earthSimSeed]
  );

  const handleToggleDutyCycle = (enabled: boolean, wakeInfra: boolean) => {
    setOffgridDutyCycle(enabled);
    setWakeOnInfrasound(wakeInfra);
  };

  const handleInspectHandoffInWorkbench = (handoffPayload: string, handoffTargetId: number) => {
    setMode(PacketMode.SYNC_BEACON);
    setTargetId(handoffTargetId);
    setPriority(PacketPriority.HIGH);
    setPayload(handoffPayload);
    setSelectedSymbolIdx(null);
    setActiveTab('workbench');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const channelParams: ChannelParams = useMemo(
    () => ({
      echoDelayMs,
      echoAttenuation: echoGain,
      secondaryEchoDelayMs: Math.max(echoDelayMs + 14.5, 24.0),
      secondaryEchoAttenuation: echoGain * 0.5,
      snrDb,
      seed,
    }),
    [echoDelayMs, echoGain, snrDb, seed]
  );

  const simResult: LoopbackResult = useMemo(() => {
    const safePayload = payload.trim() || 'PING';
    return runLoopbackSimulation(
      { payload: safePayload, targetId, mode, priority },
      channelParams
    );
  }, [payload, targetId, mode, priority, channelParams]);

  const spectrogram = useMemo(
    () => computeDualBandSpectrogram(simResult.receivedAudio, 230),
    [simResult.receivedAudio]
  );

  useEffect(() => {
    if (simResult.decodedPacket && simResult.decodedPacket.crcValid) {
      setInbox((prev) => (prev.length === 0 ? [simResult.decodedPacket!] : prev));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    return () => {
      webAudioEngine.stopPlayback();
      webAudioEngine.stopMicCapture();
    };
  }, []);

  const pushToInbox = (pkt: DecodedPacket) => {
    setInbox((prev) => [pkt, ...prev.slice(0, 49)]);
  };

  const handleRunLoopback = () => {
    const nextSeed = (seed + 17) % 10000;
    setSeed(nextSeed);
    const safePayload = payload.trim() || 'PING';
    const fresh = runLoopbackSimulation(
      { payload: safePayload, targetId, mode, priority },
      { ...channelParams, seed: nextSeed }
    );
    if (fresh.decodedPacket && fresh.decodedPacket.crcValid) {
      pushToInbox(fresh.decodedPacket);
    }
  };

  const handleTogglePlay = async () => {
    if (isPlaying) {
      webAudioEngine.stopPlayback();
      setIsPlaying(false);
      setPlayProgress(null);
      return;
    }
    const audioBuf = playTrack === 'tx' ? simResult.encoded.waveform : simResult.receivedAudio;
    setIsPlaying(true);
    setPlayProgress(0);
    try {
      await webAudioEngine.playWaveform(
        audioBuf,
        (p) => setPlayProgress(p),
        () => {
          setIsPlaying(false);
          setPlayProgress(null);
        }
      );
    } catch {
      setIsPlaying(false);
      setPlayProgress(null);
    }
  };

  const handleToggleMic = async () => {
    if (micActive) {
      webAudioEngine.stopMicCapture();
      setMicActive(false);
      setMicRms(0);
      return;
    }
    setMicError(null);
    try {
      await webAudioEngine.startMicCapture((snapshot, rms) => {
        setMicRms(rms);
        const rx = demodulateUltrasonic(snapshot, 0.34);
        if (rx.packet && rx.packet.crcValid) {
          pushToInbox(rx.packet);
        }
      });
      setMicActive(true);
    } catch (err) {
      setMicError(
        err instanceof Error
          ? err.message
          : 'Microphone access denied or unavailable in this browser.'
      );
      setMicActive(false);
    }
  };

  const applyPreset = (p: Preset) => {
    setMode(p.mode);
    setTargetId(p.targetId);
    setPriority(p.priority);
    setPayload(p.payload);
    setSelectedSymbolIdx(null);
  };

  const decoded = simResult.decodedPacket;
  const selectedMeta =
    selectedSymbolIdx !== null && selectedSymbolIdx < simResult.encoded.symbolMeta.length
      ? simResult.encoded.symbolMeta[selectedSymbolIdx]
      : null;

  const isExactDecode =
    decoded !== null &&
    decoded.crcValid &&
    decoded.payload === simResult.encoded.payloadNormalized;

  const apiSnippet = `from transceiver import AcousticTransceiver
import asyncio

async def main():
    # Initialize Tri-Band off-grid transceiver with Earth-Pulse duty cycling
    txrx = AcousticTransceiver(
        node_id=1,
        loopback_mode=False,
        offgrid_duty_cycle=True,
        earth_pulse_mode="schumann",    # "schumann" (7.83 Hz) or "microbarom" (0.20 Hz)
        earth_pulse_input="simulation", # or "hardware" (UDP/Serial/I2C barometer/geophone)
    )
    txrx.start(loop=asyncio.get_running_loop())

    # Inspect Earth-pulse PLL lock & transmit a Mode 00 wake handoff + M2M burst
    print("Earth-Pulse Sync:", txrx.get_earth_pulse_sync_status())
    await txrx.transmit_wake_handoff(target_id=3, next_burst_ms=120)
    await txrx.transmit_packet(
        target_id=3,
        command='{"CMD":"EXEC","TASK":"SYNC"}',
        human_alert=True
    )

asyncio.run(main())`;

  const copyApiSnippet = async () => {
    await navigator.clipboard.writeText(apiSnippet);
    setCopiedSnippet(true);
    setTimeout(() => setCopiedSnippet(false), 1800);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans selection:bg-cyan-500/30 selection:text-cyan-200">
      {/* Vibrant Modern SaaS Top Bar */}
      <header className="sticky top-0 z-40 bg-slate-950/80 backdrop-blur-md border-b border-slate-800/80 px-6 py-4">
        <div className="max-w-[1440px] mx-auto flex items-center justify-between gap-6">
          {/* Brand with Logo */}
          <div className="flex items-center gap-3">
            <img
              src="/src/assets/images/ultrasonic_link_logo_1795792117903.jpg"
              alt="Ultrasonic Link Logo"
              className="w-9 h-9 rounded-lg object-cover ring-2 ring-cyan-500/30 shadow-lg shadow-cyan-500/20"
            />
            <div>
              <div className="text-base font-bold tracking-tight bg-gradient-to-r from-cyan-400 via-teal-300 to-amber-300 bg-clip-text text-transparent">
                Ultrasonic Link
              </div>
              <div className="text-[10px] font-medium text-slate-400 tracking-wider uppercase">
                Buruops Intelligence Labs
              </div>
            </div>
          </div>

          {/* Navigation Tabs */}
          <nav className="hidden md:flex items-center gap-1.5 bg-slate-900/80 border border-slate-800/80 p-1 rounded-xl shadow-inner overflow-x-auto">
            {(
              [
                ['workbench', 'DSP Workbench', Cpu],
                ['earth_pulse', 'Earth-Pulse', Waves],
                ['mcp', 'MCP & Agents', Terminal],
                ['api', 'Developer API', Code],
                ['spec', 'Protocol Spec', Radio],
                ['python', 'Source Code', Zap],
              ] as Array<[AppTab, string, React.ComponentType<{ className?: string }>]>
            ).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg transition-all whitespace-nowrap shrink-0 ${
                  activeTab === key
                    ? 'bg-gradient-to-r from-cyan-500 to-teal-500 text-slate-950 shadow-md shadow-cyan-500/25 font-bold'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </nav>

          {/* Primary Action */}
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={downloadAllAsSetupScript}
              className="flex items-center gap-2 px-4 py-2.5 text-xs font-bold bg-gradient-to-r from-cyan-500 via-teal-400 to-amber-400 hover:opacity-95 text-slate-950 rounded-xl shadow-lg shadow-cyan-500/20 transition-all transform hover:scale-[1.02] whitespace-nowrap"
            >
              <span>Download SDK Bundle</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Mobile / Narrow Viewport Tab Bar */}
        <nav className="flex md:hidden items-center gap-1.5 mt-3 pt-2.5 border-t border-slate-800/80 overflow-x-auto">
          {(
            [
              ['workbench', 'Workbench'],
              ['earth_pulse', 'Earth-Pulse'],
              ['mcp', 'MCP'],
              ['api', 'API'],
              ['spec', 'Spec'],
              ['python', 'Python'],
            ] as Array<[AppTab, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setActiveTab(key)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                activeTab === key
                  ? 'bg-cyan-500 text-slate-950 font-bold'
                  : 'bg-slate-900 text-slate-400 hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 w-full max-w-[1440px] mx-auto px-6 py-8">
        {activeTab === 'workbench' && (
          <div className="space-y-6">
            {/* Hero Banner with Logo & Value Prop */}
            <div className="relative overflow-hidden bg-gradient-to-r from-slate-900 via-slate-900/90 to-slate-900 border border-slate-800/80 rounded-2xl p-6 shadow-2xl">
              <div className="absolute -right-12 -bottom-12 w-96 h-96 bg-gradient-to-br from-cyan-500/10 via-teal-500/5 to-amber-500/10 rounded-full blur-3xl pointer-events-none" />
              <div className="relative z-10 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-6">
                <div className="space-y-2 max-w-2xl">
                  <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 text-xs font-semibold tracking-wide">
                    <Zap className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Tri-Band Off-Grid Acoustic Protocol &amp; API Suite</span>
                  </div>
                  <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
                    Ultrasonic M2M, Human Morse &amp; Earth-Pulse Sync
                  </h1>
                  <p className="text-sm text-slate-300 leading-relaxed">
                    Designed for autonomous AI agents, GPS-denied off-grid clock synchronization, and air-gapped machine communication. Powered by Buruops Intelligence Labs.
                  </p>
                </div>

                {/* Telemetry Quick Badges */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 w-full lg:w-auto">
                  <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl p-3 text-center">
                    <div className="text-[10px] font-mono text-slate-400 uppercase">Sample Rate</div>
                    <div className="text-base font-bold font-mono text-cyan-400 mt-0.5">48 kHz</div>
                  </div>
                  <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl p-3 text-center">
                    <div className="text-[10px] font-mono text-slate-400 uppercase">MFSK Hopping</div>
                    <div className="text-base font-bold font-mono text-teal-300 mt-0.5">18.4–19.6k</div>
                  </div>
                  <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl p-3 text-center">
                    <div className="text-[10px] font-mono text-slate-400 uppercase">Symbol Baud</div>
                    <div className="text-base font-bold font-mono text-amber-400 mt-0.5">100 Bd</div>
                  </div>
                  <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl p-3 text-center">
                    <div className="text-[10px] font-mono text-slate-400 uppercase">CRC-8 Check</div>
                    <div className="text-base font-bold font-mono text-emerald-400 mt-0.5">SMBus 0x07</div>
                  </div>
                </div>
              </div>
            </div>

            {/* Asymmetric Split Console */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left Control Column */}
              <aside className="lg:col-span-4 xl:col-span-3 bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 space-y-6 shadow-xl backdrop-blur-md">
                {/* Presets */}
                <div>
                  <div className="text-xs font-bold text-slate-300 uppercase tracking-wider mb-2.5">
                    Protocol Presets
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {PRESETS.map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        onClick={() => applyPreset(p)}
                        className="px-3 py-2 text-xs font-medium text-left bg-slate-950 hover:bg-slate-800 text-slate-200 border border-slate-800/80 rounded-xl transition-all shadow-sm truncate"
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Packet Composer */}
                <div className="space-y-4 pt-4 border-t border-slate-800/80">
                  <div className="text-xs font-bold text-slate-300 uppercase tracking-wider">
                    Packet Composer
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-400 mb-1.5">
                      Operating Mode
                    </label>
                    <select
                      value={mode}
                      onChange={(e) => {
                        setMode(Number(e.target.value) as PacketMode);
                        setSelectedSymbolIdx(null);
                      }}
                      className="w-full bg-slate-950 border border-slate-700/80 rounded-xl px-3 py-2.5 text-xs font-mono text-slate-100 focus:outline-none focus:ring-2 focus:ring-cyan-500"
                    >
                      <option value={PacketMode.SYNC_BEACON}>
                        {MODE_LABELS[PacketMode.SYNC_BEACON]}
                      </option>
                      <option value={PacketMode.SILENT_M2M}>
                        {MODE_LABELS[PacketMode.SILENT_M2M]}
                      </option>
                      <option value={PacketMode.HUMAN_ALERT_M2M}>
                        {MODE_LABELS[PacketMode.HUMAN_ALERT_M2M]}
                      </option>
                      <option value={PacketMode.HUMAN_AUDIBLE_ONLY}>
                        {MODE_LABELS[PacketMode.HUMAN_AUDIBLE_ONLY]}
                      </option>
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-400 mb-1.5">
                        Target ID (0–15)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={15}
                        value={targetId}
                        onChange={(e) =>
                          setTargetId(Math.max(0, Math.min(15, Number(e.target.value) || 0)))
                        }
                        className="w-full bg-slate-950 border border-slate-700/80 rounded-xl px-3 py-2 text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:ring-2 focus:ring-cyan-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-400 mb-1.5">Priority</label>
                      <select
                        value={priority}
                        onChange={(e) => setPriority(Number(e.target.value) as PacketPriority)}
                        className="w-full bg-slate-950 border border-slate-700/80 rounded-xl px-2.5 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:ring-2 focus:ring-cyan-500"
                      >
                        <option value={PacketPriority.LOW}>
                          {PRIORITY_LABELS[PacketPriority.LOW]}
                        </option>
                        <option value={PacketPriority.NORMAL}>
                          {PRIORITY_LABELS[PacketPriority.NORMAL]}
                        </option>
                        <option value={PacketPriority.HIGH}>
                          {PRIORITY_LABELS[PacketPriority.HIGH]}
                        </option>
                        <option value={PacketPriority.CRITICAL}>
                          {PRIORITY_LABELS[PacketPriority.CRITICAL]}
                        </option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-400 mb-1.5">
                      ASCII / JSON Payload
                    </label>
                    <input
                      type="text"
                      maxLength={48}
                      value={payload}
                      onChange={(e) => {
                        setPayload(e.target.value);
                        setSelectedSymbolIdx(null);
                      }}
                      placeholder='{"CMD":"PING"}'
                      className="w-full bg-slate-950 border border-slate-700/80 rounded-xl px-3.5 py-2.5 text-xs font-mono text-slate-100 focus:outline-none focus:ring-2 focus:ring-cyan-500"
                    />
                    <div className="mt-1.5 text-[11px] font-mono text-slate-400 truncate">
                      Morse: {simResult.encoded.morseString || '—'}
                    </div>
                  </div>
                </div>

                {/* Acoustic Channel Simulator */}
                <div className="space-y-4 pt-4 border-t border-slate-800/80">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-300 uppercase tracking-wider">
                      Channel Simulator
                    </span>
                    <span className="text-[10px] font-mono text-cyan-400 bg-cyan-500/10 px-2 py-0.5 rounded-full">
                      Echo + AWGN
                    </span>
                  </div>

                  <div>
                    <div className="flex justify-between text-xs font-mono mb-1">
                      <span className="text-slate-400">Room Echo Delay</span>
                      <span className="text-slate-200 tabular-nums">
                        {echoDelayMs.toFixed(1)} ms
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={35}
                      step={0.5}
                      value={echoDelayMs}
                      onChange={(e) => setEchoDelayMs(Number(e.target.value))}
                      className="w-full accent-cyan-400 cursor-pointer"
                    />
                  </div>

                  <div>
                    <div className="flex justify-between text-xs font-mono mb-1">
                      <span className="text-slate-400">Echo Gain</span>
                      <span className="text-slate-200 tabular-nums">
                        {(echoGain * 100).toFixed(0)} %
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={0.65}
                      step={0.01}
                      value={echoGain}
                      onChange={(e) => setEchoGain(Number(e.target.value))}
                      className="w-full accent-cyan-400 cursor-pointer"
                    />
                  </div>

                  <div>
                    <div className="flex justify-between text-xs font-mono mb-1">
                      <span className="text-slate-400">Channel SNR</span>
                      <span className="text-slate-200 tabular-nums">
                        {snrDb >= 40 ? 'Clean (∞)' : `${snrDb.toFixed(1)} dB`}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-2}
                      max={40}
                      step={1}
                      value={snrDb}
                      onChange={(e) => setSnrDb(Number(e.target.value))}
                      className="w-full accent-cyan-400 cursor-pointer"
                    />
                  </div>
                </div>

                {/* Playback & Mic controls */}
                <div className="space-y-3 pt-4 border-t border-slate-800/80">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-400">Playback Track</span>
                    <div className="flex items-center gap-1 p-0.5 bg-slate-950 border border-slate-800 rounded-lg">
                      <button
                        type="button"
                        onClick={() => setPlayTrack('tx')}
                        className={`px-2.5 py-1 text-[11px] font-mono rounded-md font-medium transition-all ${
                          playTrack === 'tx'
                            ? 'bg-cyan-500 text-slate-950'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        TX Clean
                      </button>
                      <button
                        type="button"
                        onClick={() => setPlayTrack('rx')}
                        className={`px-2.5 py-1 text-[11px] font-mono rounded-md font-medium transition-all ${
                          playTrack === 'rx'
                            ? 'bg-cyan-500 text-slate-950'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        RX Echo
                      </button>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleTogglePlay}
                    className={`w-full flex items-center justify-center gap-2 px-4 py-3 text-xs font-bold rounded-xl transition-all shadow-lg ${
                      isPlaying
                        ? 'bg-rose-500 hover:bg-rose-400 text-slate-950 shadow-rose-500/25'
                        : 'bg-gradient-to-r from-cyan-500 to-teal-400 hover:opacity-95 text-slate-950 shadow-cyan-500/25'
                    }`}
                  >
                    {isPlaying ? (
                      <>
                        <Square className="w-4 h-4 fill-current" />
                        <span>Stop Audio Output</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-4 h-4 fill-current" />
                        <span>Play Acoustic Waveform</span>
                      </>
                    )}
                  </button>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={handleRunLoopback}
                      className="flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 rounded-xl transition-all"
                    >
                      <RefreshCw className="w-3.5 h-3.5 text-cyan-400" />
                      <span>Run Sim</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleToggleMic}
                      className={`flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-semibold border rounded-xl transition-all ${
                        micActive
                          ? 'bg-emerald-500/20 border-emerald-500/60 text-emerald-300'
                          : 'bg-slate-950 hover:bg-slate-800 text-slate-300 border-slate-700'
                      }`}
                    >
                      {micActive ? (
                        <>
                          <MicOff className="w-3.5 h-3.5" />
                          <span>Stop Mic</span>
                        </>
                      ) : (
                        <>
                          <Mic className="w-3.5 h-3.5" />
                          <span>Live Mic</span>
                        </>
                      )}
                    </button>
                  </div>

                  {micActive && (
                    <div className="text-[11px] font-mono tabular-nums text-emerald-400 flex items-center justify-between pt-1 bg-emerald-500/10 px-3 py-1.5 rounded-lg border border-emerald-500/20">
                      <span>● Mic Capture Active</span>
                      <span>RMS {(micRms * 100).toFixed(1)}%</span>
                    </div>
                  )}
                  {micError && (
                    <div className="text-[11px] text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-xl p-2.5">
                      {micError}
                    </div>
                  )}
                </div>
              </aside>

              {/* Main Stage */}
              <section className="lg:col-span-8 xl:col-span-9 space-y-6">
                {/* Spectrogram Canvas */}
                <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 shadow-xl backdrop-blur-md space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-bold text-white">
                        Real-Time Dual-Band Spectrogram Waterfall
                      </h2>
                      <p className="text-xs text-slate-400">
                        Interactive spectral view displaying ultrasonic 4-MFSK frequency hopping and 900 Hz human Morse carriers.
                      </p>
                    </div>
                    <div className="flex items-center gap-2 text-xs font-mono text-cyan-400 bg-cyan-500/10 px-3 py-1 rounded-full border border-cyan-500/20">
                      <Volume2 className="w-3.5 h-3.5" />
                      <span>
                        Header 0x
                        {simResult.encoded.headerByte.toString(16).toUpperCase().padStart(2, '0')}
                      </span>
                    </div>
                  </div>

                  <SpectrogramCanvas
                    spectrogram={spectrogram}
                    playProgress={playProgress}
                    syncPeakMs={
                      mode === PacketMode.HUMAN_AUDIBLE_ONLY ? null : simResult.nccPeakMs
                    }
                    durationMs={simResult.encoded.durationMs}
                    selectedSymbolStartMs={selectedMeta ? selectedMeta.startMs : null}
                  />
                </div>

                {/* Signal Scope & Goertzel Matrix */}
                <SignalScopePanel
                  result={simResult}
                  selectedSymbolIdx={selectedSymbolIdx}
                  onSelectSymbol={setSelectedSymbolIdx}
                />

                {/* Demodulated Verification Card */}
                <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 shadow-xl backdrop-blur-md">
                  <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                    <h3 className="text-sm font-bold text-white">
                      Channel Recovery &amp; CRC-8 Status
                    </h3>
                    <span
                      className={`text-xs font-mono font-bold px-3 py-1 rounded-full border ${
                        isExactDecode
                          ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                          : 'bg-rose-500/15 border-rose-500/30 text-rose-300'
                      }`}
                    >
                      {isExactDecode ? '● Bit-Exact Recovery Verified' : '✖ Integrity Check Failed'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs font-mono">
                    <div className="bg-slate-950 border border-slate-800/80 rounded-xl p-4 space-y-2">
                      <div className="text-slate-400 uppercase text-[10px]">Transmitted Packet (TX)</div>
                      <div className="text-white text-sm font-bold break-all">
                        {simResult.encoded.payloadNormalized}
                      </div>
                      <div className="text-slate-400 tabular-nums text-[11px]">
                        Mode: {MODE_LABELS[simResult.encoded.mode]} | Target: {simResult.encoded.targetId} | CRC-8: 0x
                        {simResult.encoded.crc8.toString(16).toUpperCase().padStart(2, '0')}
                      </div>
                    </div>

                    <div className="bg-slate-950 border border-slate-800/80 rounded-xl p-4 space-y-2">
                      <div className="text-slate-400 uppercase text-[10px]">Received &amp; Decoded (RX)</div>
                      <div
                        className={`text-sm font-bold break-all ${
                          isExactDecode ? 'text-emerald-300' : 'text-rose-300'
                        }`}
                      >
                        {decoded ? decoded.payload : '<No valid sync or CRC match>'}
                      </div>
                      <div className="text-slate-400 tabular-nums text-[11px]">
                        {decoded
                          ? `SNR: ${decoded.snrDb.toFixed(1)} dB | NCC: ${decoded.syncConfidence.toFixed(3)} | Band: ${decoded.band}`
                          : 'Awaiting clean frame capture'}
                      </div>
                    </div>
                  </div>
                </div>
              </section>
            </div>
          </div>
        )}

        {activeTab === 'earth_pulse' && (
          <EarthPulseView
            pulseMode={pulseMode}
            onPulseModeChange={setPulseMode}
            offgridDutyCycle={offgridDutyCycle}
            wakeOnInfrasound={wakeOnInfrasound}
            onToggleDutyCycle={handleToggleDutyCycle}
            simResult={earthPulseSim}
            beaconFreqHz={beaconFreqHz}
            onBeaconFreqChange={setBeaconFreqHz}
            driftPpm={driftPpm}
            onDriftPpmChange={setDriftPpm}
            noiseStd={earthNoiseStd}
            onNoiseStdChange={setEarthNoiseStd}
            injectBeacon={injectBeacon}
            onInjectBeaconChange={setInjectBeacon}
            onReseedEarthSim={() => setEarthSimSeed((s) => (s + 37) % 10000)}
            channelParams={channelParams}
            onHandoffPacket={pushToInbox}
            onInspectInWorkbench={handleInspectHandoffInWorkbench}
          />
        )}

        {activeTab === 'mcp' && (
          <McpConsoleView
            inbox={inbox}
            onPacketReceived={pushToInbox}
            onClearInbox={() => setInbox([])}
            channelParams={channelParams}
            offgridDutyCycle={offgridDutyCycle}
            wakeOnInfrasound={wakeOnInfrasound}
            onToggleDutyCycle={handleToggleDutyCycle}
            earthPulseSim={earthPulseSim}
          />
        )}

        {activeTab === 'api' && (
          <div className="space-y-6 max-w-4xl mx-auto">
            <div className="bg-gradient-to-r from-slate-900 to-slate-900/90 border border-slate-800/80 rounded-2xl p-6 shadow-xl space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="p-3 bg-cyan-500/15 border border-cyan-500/30 rounded-xl text-cyan-400">
                    <Code className="w-6 h-6" />
                  </div>
                  <div>
                    <h1 className="text-xl font-bold text-white">Developer API &amp; SDK Integration</h1>
                    <p className="text-xs text-slate-400">
                      Interact with the Ultrasonic Link acoustic modem programmatically from Python or external agent runtimes.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={copyApiSnippet}
                  className="flex items-center gap-2 px-3.5 py-2 text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-xl transition-all"
                >
                  {copiedSnippet ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Copied Snippet</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy Python API Code</span>
                    </>
                  )}
                </button>
              </div>

              <pre className="p-4 bg-slate-950 border border-slate-800/80 rounded-xl text-xs font-mono text-cyan-300 overflow-x-auto leading-relaxed">
                {apiSnippet}
              </pre>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 space-y-3">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Terminal className="w-4 h-4 text-cyan-400" />
                  <span>REST / MCP JSON-RPC Endpoints</span>
                </h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  The protocol exposes standard tools via FastMCP and Python bindings. Agents can invoke `send_machine_packet`, `broadcast_human_morse`, and poll `read_acoustic_inbox`.
                </p>
              </div>

              <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 space-y-3">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-teal-400" />
                  <span>Hardware Transceiver Bindings</span>
                </h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Powered by PortAudio (`sounddevice`) for sample-accurate 48 kHz speaker transmission and continuous background microphone demodulation.
                </p>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'spec' && <ProtocolSpecView />}

        {activeTab === 'python' && <PythonCodeView />}
      </main>

      {/* Quiet Attribution Footer */}
      <footer className="border-t border-slate-800/80 bg-slate-950/80 px-6 py-4 mt-8">
        <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500">
          <div>
            Ultrasonic Link · Open Source under Apache License 2.0
          </div>
          <div className="flex items-center gap-3">
            <span>
              Engineered by{' '}
              <a
                href="https://buruops.com"
                target="_blank"
                rel="noreferrer"
                className="text-cyan-400 hover:text-cyan-300 font-medium transition-colors"
              >
                Buruops Intelligence Labs
              </a>
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}
