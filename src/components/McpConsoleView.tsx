import React, { useState } from 'react';
import { Copy, Check, Send, Radio, Inbox, Trash2, Volume2, Waves, Power } from 'lucide-react';
import {
  ChannelParams,
  DecodedPacket,
  MODE_LABELS,
  PacketMode,
  PacketPriority,
  PRIORITY_LABELS,
  runLoopbackSimulation,
} from '../dsp/acousticModem';
import { EarthPulseSimResult } from '../dsp/earthPulseSync';
import { webAudioEngine } from '../dsp/webAudioEngine';

interface McpConsoleViewProps {
  inbox: DecodedPacket[];
  onPacketReceived: (pkt: DecodedPacket) => void;
  onClearInbox: () => void;
  channelParams: ChannelParams;
  offgridDutyCycle: boolean;
  wakeOnInfrasound: boolean;
  onToggleDutyCycle: (enabled: boolean, wakeOnInfrasound: boolean) => void;
  earthPulseSim: EarthPulseSimResult;
}

interface RpcTrace {
  id: number;
  tool: string;
  timestamp: string;
  request: Record<string, unknown>;
  response: Record<string, unknown>;
}

const MCP_CLIENT_CONFIG = `{
  "mcpServers": {
    "ultrasonic-link": {
      "command": "python3",
      "args": ["/absolute/path/to/python/mcp_server.py"],
      "env": {
        "ACOUSTIC_NODE_ID": "1",
        "ACOUSTIC_LOOPBACK": "0",
        "ACOUSTIC_OFFGRID_DUTY_CYCLE": "1",
        "ACOUSTIC_EARTH_PULSE_MODE": "schumann",
        "ACOUSTIC_EARTH_PULSE_INPUT": "simulation"
      }
    }
  }
}`;

export const McpConsoleView: React.FC<McpConsoleViewProps> = ({
  inbox,
  onPacketReceived,
  onClearInbox,
  channelParams,
  offgridDutyCycle,
  wakeOnInfrasound,
  onToggleDutyCycle,
  earthPulseSim,
}) => {
  const [targetId, setTargetId] = useState<number>(3);
  const [command, setCommand] = useState<string>('{"CMD":"SYNC","NODE":3}');
  const [humanAlert, setHumanAlert] = useState<boolean>(false);
  const [priority, setPriority] = useState<PacketPriority>(PacketPriority.NORMAL);

  const [morseMessage, setMorseMessage] = useState<string>('ALERT LAB 04 CHECK TEMP');
  const [playOnSend, setPlayOnSend] = useState<boolean>(false);
  const [traces, setTraces] = useState<RpcTrace[]>([]);
  const [copiedConfig, setCopiedConfig] = useState(false);

  const pushTrace = (
    tool: string,
    request: Record<string, unknown>,
    response: Record<string, unknown>
  ) => {
    setTraces((prev) => [
      {
        id: Date.now() + Math.floor(Math.random() * 1000),
        tool,
        timestamp: new Date().toLocaleTimeString(),
        request,
        response,
      },
      ...prev.slice(0, 14),
    ]);
  };

  const buildEarthPulsePayload = (dutyEnabled: boolean, wakeInfra: boolean) => ({
    input_mode: 'simulation',
    pulse_mode: earthPulseSim.pulseMode,
    target_freq_hz: earthPulseSim.targetFreqHz,
    detected_freq_hz: Number(earthPulseSim.detectedFreqHz.toFixed(4)),
    phase_locked: earthPulseSim.phaseLocked,
    lock_confidence: Number(earthPulseSim.lockConfidence.toFixed(4)),
    clock_drift_ppm: Number(earthPulseSim.clockDriftPpm.toFixed(1)),
    ambient_snr_db: Number(earthPulseSim.ambientSnrDb.toFixed(2)),
    beacon_freq_hz: earthPulseSim.beaconFreqHz,
    beacon_snr_db: Number(earthPulseSim.beaconPeakSnrDb.toFixed(2)),
    offgrid_duty_cycle: dutyEnabled,
    wake_on_infrasound: wakeInfra,
    ultrasonic_rx_state: dutyEnabled ? 'duty_cycled_sleep' : 'awake',
    window_active: earthPulseSim.wakeEvents.length > 0,
    sync_epoch: earthPulseSim.syncEpoch,
  });

  const handleSendMachinePacket = async () => {
    if (!command.trim()) return;
    const mode = humanAlert ? PacketMode.HUMAN_ALERT_M2M : PacketMode.SILENT_M2M;
    const sim = runLoopbackSimulation(
      { payload: command, targetId, mode, priority },
      { ...channelParams, seed: Date.now() & 0xffff }
    );

    if (playOnSend) {
      void webAudioEngine.playWaveform(sim.encoded.waveform);
    }

    if (sim.decodedPacket && sim.decodedPacket.crcValid) {
      const tagged: DecodedPacket = {
        ...sim.decodedPacket,
        rxTrigger: offgridDutyCycle ? 'earth_pulse_window' : 'continuous',
        syncEpoch: offgridDutyCycle ? earthPulseSim.syncEpoch : null,
      };
      onPacketReceived(tagged);
    }

    pushTrace(
      'send_machine_packet',
      {
        target_id: targetId,
        command,
        human_alert: humanAlert,
        priority,
      },
      {
        status: 'transmitted',
        mode: humanAlert ? 'HUMAN_ALERT_M2M' : 'SILENT_M2M',
        target_id: targetId,
        priority: PRIORITY_LABELS[priority],
        header_hex: `0x${sim.encoded.headerByte.toString(16).toUpperCase().padStart(2, '0')}`,
        crc8_hex: `0x${sim.encoded.crc8.toString(16).toUpperCase().padStart(2, '0')}`,
        symbol_count: sim.encoded.symbols.length,
        duration_ms: Number(sim.encoded.durationMs.toFixed(1)),
        loopback_rx_verified: Boolean(sim.decodedPacket?.crcValid),
      }
    );
  };

  const handleBroadcastMorse = async () => {
    if (!morseMessage.trim()) return;
    const sim = runLoopbackSimulation(
      {
        payload: morseMessage,
        targetId: 0,
        mode: PacketMode.HUMAN_AUDIBLE_ONLY,
        priority: PacketPriority.HIGH,
      },
      { ...channelParams, seed: Date.now() & 0xffff }
    );

    if (playOnSend) {
      void webAudioEngine.playWaveform(sim.encoded.waveform);
    }

    if (sim.decodedPacket) {
      onPacketReceived(sim.decodedPacket);
    }

    pushTrace(
      'broadcast_human_morse',
      { message: morseMessage },
      {
        status: 'broadcasted',
        mode: 'HUMAN_AUDIBLE_ONLY',
        carrier_hz: 900.0,
        speed_wpm: 18,
        morse_representation: sim.encoded.morseString,
        duration_ms: Number(sim.encoded.durationMs.toFixed(1)),
      }
    );
  };

  const handleGetEarthPulseStatus = () => {
    pushTrace(
      'get_earth_pulse_sync_status',
      {},
      buildEarthPulsePayload(offgridDutyCycle, wakeOnInfrasound)
    );
  };

  const handleSetDutyCycle = (enabled: boolean, wakeInfra: boolean) => {
    onToggleDutyCycle(enabled, wakeInfra);
    pushTrace(
      'set_offgrid_duty_cycle',
      { enabled, wake_on_infrasound: wakeInfra },
      {
        status: 'updated',
        offgrid_duty_cycle: enabled,
        wake_on_infrasound: wakeInfra,
        earth_pulse_sync: buildEarthPulsePayload(enabled, wakeInfra),
      }
    );
  };

  const handleReadInbox = (clearAfterRead: boolean) => {
    const triggerSummary = {
      continuous: 0,
      earth_pulse_window: 0,
      infrasound_beacon: 0,
    };
    const snapshot = inbox.slice(0, 20).map((pkt) => {
      triggerSummary[pkt.rxTrigger] = (triggerSummary[pkt.rxTrigger] ?? 0) + 1;
      return {
        mode: MODE_LABELS[pkt.mode],
        target_id: pkt.targetId,
        priority: PRIORITY_LABELS[pkt.priority],
        payload: pkt.payload,
        crc8: `0x${pkt.crc8.toString(16).toUpperCase().padStart(2, '0')}`,
        crc_valid: pkt.crcValid,
        snr_db: Number(pkt.snrDb.toFixed(2)),
        band: pkt.band,
        rx_trigger: pkt.rxTrigger,
        sync_epoch: pkt.syncEpoch,
      };
    });
    if (clearAfterRead) {
      onClearInbox();
    }
    pushTrace(
      'read_acoustic_inbox',
      { limit: 20, clear_after_read: clearAfterRead },
      {
        node_id: 1,
        offgrid_duty_cycle: offgridDutyCycle,
        packet_count: snapshot.length,
        rx_trigger_summary: triggerSummary,
        packets: snapshot,
      }
    );
  };

  const copyConfig = async () => {
    await navigator.clipboard.writeText(MCP_CLIENT_CONFIG);
    setCopiedConfig(true);
    setTimeout(() => setCopiedConfig(false), 1800);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800 pb-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">
            MCP Server Tool Simulator &amp; Tri-Band Inbox
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Execute FastMCP tool calls directly through the live 48 kHz + &lt;20 Hz Earth-Pulse
            modem and inspect JSON-RPC request/response payloads.
          </p>
        </div>
        <label className="flex items-center gap-2.5 text-xs font-medium text-slate-300 cursor-pointer select-none bg-slate-900 border border-slate-800 px-3.5 py-2 rounded-xl">
          <input
            type="checkbox"
            checked={playOnSend}
            onChange={(e) => setPlayOnSend(e.target.checked)}
            className="accent-cyan-500 w-3.5 h-3.5"
          />
          <Volume2 className="w-3.5 h-3.5 text-cyan-400" />
          <span>Play audio on tool call</span>
        </label>
      </div>

      {/* Interactive MCP Tool Cards — Row 1 (Acoustic TX & Inbox) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Tool 1: send_machine_packet */}
        <div className="lg:col-span-5 bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 flex flex-col justify-between shadow-lg">
          <div>
            <div className="flex items-center justify-between mb-1">
              <h2 className="text-sm font-mono font-semibold text-cyan-300">
                send_machine_packet
              </h2>
              <span className="text-xs font-mono text-slate-500">Mode 01 / 10</span>
            </div>
            <p className="text-xs text-slate-400 mb-4">
              Transmit an ultrasonic MFSK command packet with CRC-8 verification and optional
              parallel 900 Hz human alert.
            </p>

            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">
                    target_id (0 = broadcast)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={15}
                    value={targetId}
                    onChange={(e) =>
                      setTargetId(Math.max(0, Math.min(15, Number(e.target.value) || 0)))
                    }
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-cyan-500"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">priority</label>
                  <select
                    value={priority}
                    onChange={(e) => setPriority(Number(e.target.value) as PacketPriority)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                  >
                    <option value={PacketPriority.LOW}>0 · Low</option>
                    <option value={PacketPriority.NORMAL}>1 · Normal</option>
                    <option value={PacketPriority.HIGH}>2 · High</option>
                    <option value={PacketPriority.CRITICAL}>3 · Critical</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1">command (ASCII / JSON)</label>
                <input
                  type="text"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={humanAlert}
                  onChange={(e) => setHumanAlert(e.target.checked)}
                  className="accent-amber-500 w-3.5 h-3.5"
                />
                <span>human_alert = true (parallel 900 Hz 18 WPM Morse)</span>
              </label>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSendMachinePacket}
            className="mt-5 w-full flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-bold bg-gradient-to-r from-cyan-500 to-teal-400 hover:opacity-95 text-slate-950 rounded-xl transition-all whitespace-nowrap"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Invoke send_machine_packet</span>
          </button>
        </div>

        {/* Tool 2: broadcast_human_morse */}
        <div className="lg:col-span-4 bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 flex flex-col justify-between shadow-lg">
          <div>
            <div className="flex items-center justify-between mb-1">
              <h2 className="text-sm font-mono font-semibold text-amber-300">
                broadcast_human_morse
              </h2>
              <span className="text-xs font-mono text-slate-500">Mode 11</span>
            </div>
            <p className="text-xs text-slate-400 mb-4">
              Key a standalone 900 Hz audible Morse alert at 18 WPM with 3 ms Hanning pulse
              shaping.
            </p>

            <div>
              <label className="block text-xs text-slate-400 mb-1">message</label>
              <textarea
                rows={4}
                value={morseMessage}
                onChange={(e) => setMorseMessage(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-amber-500 resize-none"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={handleBroadcastMorse}
            className="mt-5 w-full flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-bold bg-amber-400 hover:bg-amber-300 text-slate-950 rounded-xl transition-all whitespace-nowrap"
          >
            <Radio className="w-3.5 h-3.5" />
            <span>Invoke broadcast_human_morse</span>
          </button>
        </div>

        {/* Tool 3: read_acoustic_inbox */}
        <div className="lg:col-span-3 bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 flex flex-col justify-between shadow-lg">
          <div>
            <div className="flex items-center justify-between mb-1">
              <h2 className="text-sm font-mono font-semibold text-emerald-300">
                read_acoustic_inbox
              </h2>
              <span className="text-xs font-mono text-slate-500">Resource</span>
            </div>
            <p className="text-xs text-slate-400 mb-4">
              Poll CRC-8 validated packets along with each packet&apos;s{' '}
              <span className="font-mono text-slate-300">rx_trigger</span> wake source.
            </p>

            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
              <div className="text-[11px] font-mono text-slate-400">Buffered Packets</div>
              <div className="text-3xl font-mono font-semibold tabular-nums text-slate-100 mt-1">
                {inbox.length}
                <span className="text-xs text-slate-500 ml-1.5 font-normal">frames</span>
              </div>
              <div className="text-[11px] font-mono text-slate-500 mt-1">
                URI: acoustic://inbox/recent
              </div>
            </div>
          </div>

          <div className="mt-5 space-y-2">
            <button
              type="button"
              onClick={() => handleReadInbox(false)}
              className="w-full flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 rounded-xl transition-colors whitespace-nowrap"
            >
              <Inbox className="w-3.5 h-3.5 text-emerald-400" />
              <span>Poll Inbox</span>
            </button>
            <button
              type="button"
              onClick={() => handleReadInbox(true)}
              className="w-full flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium bg-transparent hover:bg-slate-800/70 text-slate-400 hover:text-slate-200 border border-slate-800 rounded-xl transition-colors whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Poll &amp; Flush</span>
            </button>
          </div>
        </div>
      </div>

      {/* Row 2: Tri-Band Off-Grid Earth-Pulse MCP Tools */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 flex flex-col justify-between shadow-lg">
          <div>
            <div className="flex items-center justify-between mb-1">
              <h2 className="text-sm font-mono font-semibold text-teal-300">
                get_earth_pulse_sync_status
              </h2>
              <span className="text-xs font-mono text-slate-500">&lt; 20 Hz PLL</span>
            </div>
            <p className="text-xs text-slate-400 mb-3">
              Query current Earth-pulse phase lock, estimated clock drift (ppm), ambient frequency,
              and active listening window state.
            </p>
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs font-mono tabular-nums text-slate-300 flex flex-wrap gap-x-4 gap-y-1">
              <span>Mode: {earthPulseSim.pulseMode}</span>
              <span>Freq: {earthPulseSim.detectedFreqHz.toFixed(3)} Hz</span>
              <span>Drift: {earthPulseSim.clockDriftPpm.toFixed(0)} ppm</span>
              <span className={earthPulseSim.phaseLocked ? 'text-emerald-400' : 'text-amber-400'}>
                {earthPulseSim.phaseLocked ? 'Locked' : 'Acquiring'}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={handleGetEarthPulseStatus}
            className="mt-4 w-full flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-bold bg-teal-500/20 hover:bg-teal-500/30 text-teal-200 border border-teal-500/40 rounded-xl transition-colors whitespace-nowrap"
          >
            <Waves className="w-3.5 h-3.5" />
            <span>Invoke get_earth_pulse_sync_status</span>
          </button>
        </div>

        <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 flex flex-col justify-between shadow-lg">
          <div>
            <div className="flex items-center justify-between mb-1">
              <h2 className="text-sm font-mono font-semibold text-cyan-300">
                set_offgrid_duty_cycle
              </h2>
              <span className="text-xs font-mono text-slate-500">Power Mgmt</span>
            </div>
            <p className="text-xs text-slate-400 mb-3">
              Toggle Earth-pulse-synchronized power-saving sleep/wake windows for the 48 kHz
              ultrasonic receiver.
            </p>
            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300 bg-slate-950 border border-slate-800 rounded-xl p-3">
              <span className="font-mono">
                Duty Cycle:{' '}
                <strong className={offgridDutyCycle ? 'text-emerald-400' : 'text-slate-400'}>
                  {offgridDutyCycle ? 'ENABLED' : 'CONTINUOUS'}
                </strong>
              </span>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={wakeOnInfrasound}
                  onChange={(e) => handleSetDutyCycle(offgridDutyCycle, e.target.checked)}
                  className="accent-amber-400 w-3.5 h-3.5"
                />
                <span>wake_on_infrasound</span>
              </label>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => handleSetDutyCycle(true, wakeOnInfrasound)}
              className="flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-bold bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border border-emerald-500/40 rounded-xl transition-colors whitespace-nowrap"
            >
              <Power className="w-3.5 h-3.5" />
              <span>Enable Duty Cycle</span>
            </button>
            <button
              type="button"
              onClick={() => handleSetDutyCycle(false, wakeOnInfrasound)}
              className="flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-xl transition-colors whitespace-nowrap"
            >
              <span>Continuous 48 kHz</span>
            </button>
          </div>
        </div>
      </div>

      {/* Live Decoded Inbox Table + JSON-RPC Log + Client Config */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 space-y-5">
          {/* Decoded Packet Table */}
          <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl overflow-hidden shadow-lg">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">Decoded Acoustic Inbox</h3>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                {inbox.length} validated frames
              </span>
            </div>
            {inbox.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No packets received yet. Invoke a tool above or transmit from the DSP Workbench.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-[11px] font-mono text-slate-400 bg-slate-950">
                      <th className="py-2.5 px-3 font-medium">Time</th>
                      <th className="py-2.5 px-3 font-medium">Mode</th>
                      <th className="py-2.5 px-3 font-medium">RX Trigger</th>
                      <th className="py-2.5 px-3 font-medium">Payload</th>
                      <th className="py-2.5 px-3 font-medium">CRC-8</th>
                      <th className="py-2.5 px-3 font-medium text-right">SNR</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 text-xs font-mono tabular-nums">
                    {inbox.map((pkt) => (
                      <tr key={pkt.id} className="hover:bg-slate-800/30">
                        <td className="py-2.5 px-3 text-slate-400 whitespace-nowrap">
                          {new Date(pkt.timestamp).toLocaleTimeString()}
                        </td>
                        <td className="py-2.5 px-3 text-slate-300 whitespace-nowrap">
                          {pkt.band === 'audible_900hz' ? '11 · Audible' : MODE_LABELS[pkt.mode]}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={
                              pkt.rxTrigger === 'infrasound_beacon'
                                ? 'text-amber-300'
                                : pkt.rxTrigger === 'earth_pulse_window'
                                ? 'text-emerald-300'
                                : 'text-slate-400'
                            }
                          >
                            {pkt.rxTrigger}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-cyan-300 max-w-[200px] truncate">
                          {pkt.payload}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className={pkt.crcValid ? 'text-emerald-400' : 'text-rose-400'}>
                            {pkt.band === 'audible_900hz'
                              ? '900Hz OK'
                              : `0x${pkt.crc8.toString(16).toUpperCase().padStart(2, '0')} ${
                                  pkt.crcValid ? 'PASS' : 'FAIL'
                                }`}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-300 whitespace-nowrap">
                          {pkt.snrDb.toFixed(1)} dB
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* MCP Client Config */}
          <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl overflow-hidden shadow-lg">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">
                MCP Client Configuration (stdio transport)
              </h3>
              <button
                type="button"
                onClick={copyConfig}
                className="flex items-center gap-1.5 text-xs font-medium text-slate-300 hover:text-cyan-300 transition-colors whitespace-nowrap"
              >
                {copiedConfig ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy JSON</span>
                  </>
                )}
              </button>
            </div>
            <pre className="p-4 text-xs font-mono text-slate-300 bg-slate-950 overflow-x-auto leading-relaxed">
              {MCP_CLIENT_CONFIG}
            </pre>
          </div>
        </div>

        {/* Live MCP Tool Call Trace */}
        <div className="lg:col-span-5 bg-slate-900/90 border border-slate-800/80 rounded-2xl overflow-hidden flex flex-col shadow-lg">
          <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-bold text-white">Tool Call JSON Trace</h3>
            <span className="text-xs font-mono text-slate-400">{traces.length} calls</span>
          </div>
          <div className="p-4 space-y-3 overflow-y-auto max-h-[560px] flex-1 bg-slate-950">
            {traces.length === 0 ? (
              <div className="text-xs text-slate-500 text-center py-12">
                Invoke any MCP tool above to inspect structured request and response envelopes.
              </div>
            ) : (
              traces.map((tr) => (
                <div
                  key={tr.id}
                  className="border border-slate-800 rounded-xl bg-slate-900 p-3 text-[11px] font-mono"
                >
                  <div className="flex items-center justify-between text-slate-400 pb-2 mb-2 border-b border-slate-800">
                    <span className="text-cyan-300 font-semibold">{tr.tool}</span>
                    <span className="tabular-nums">{tr.timestamp}</span>
                  </div>
                  <div className="text-slate-500 mb-1">Arguments</div>
                  <pre className="text-slate-300 overflow-x-auto mb-2">
                    {JSON.stringify(tr.request, null, 2)}
                  </pre>
                  <div className="text-slate-500 mb-1">Result</div>
                  <pre className="text-emerald-300 overflow-x-auto">
                    {JSON.stringify(tr.response, null, 2)}
                  </pre>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
