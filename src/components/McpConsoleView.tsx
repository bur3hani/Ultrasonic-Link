import React, { useState } from 'react';
import { Copy, Check, Send, Radio, Inbox, Trash2, Volume2 } from 'lucide-react';
import {
  ChannelParams,
  DecodedPacket,
  MODE_LABELS,
  PacketMode,
  PacketPriority,
  PRIORITY_LABELS,
  runLoopbackSimulation,
} from '../dsp/acousticModem';
import { webAudioEngine } from '../dsp/webAudioEngine';

interface McpConsoleViewProps {
  inbox: DecodedPacket[];
  onPacketReceived: (pkt: DecodedPacket) => void;
  onClearInbox: () => void;
  channelParams: ChannelParams;
}

interface RpcTrace {
  id: number;
  tool: string;
  timestamp: string;
  request: Record<string, unknown>;
  response: Record<string, unknown>;
}

const CLAUDE_CONFIG_SNIPPET = `{
  "mcpServers": {
    "dual-band-acoustic-modem": {
      "command": "python3",
      "args": ["/absolute/path/to/mcp_server.py"],
      "env": {
        "ACOUSTIC_NODE_ID": "1",
        "ACOUSTIC_LOOPBACK": "0"
      }
    }
  }
}`;

export const McpConsoleView: React.FC<McpConsoleViewProps> = ({
  inbox,
  onPacketReceived,
  onClearInbox,
  channelParams,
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
      onPacketReceived(sim.decodedPacket);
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

  const handleReadInbox = (clearAfterRead: boolean) => {
    const snapshot = inbox.slice(0, 20).map((pkt) => ({
      mode: MODE_LABELS[pkt.mode],
      target_id: pkt.targetId,
      priority: PRIORITY_LABELS[pkt.priority],
      payload: pkt.payload,
      crc8: `0x${pkt.crc8.toString(16).toUpperCase().padStart(2, '0')}`,
      crc_valid: pkt.crcValid,
      snr_db: Number(pkt.snrDb.toFixed(2)),
      band: pkt.band,
    }));
    if (clearAfterRead) {
      onClearInbox();
    }
    pushTrace(
      'read_acoustic_inbox',
      { limit: 20, clear_after_read: clearAfterRead },
      {
        node_id: 1,
        packet_count: snapshot.length,
        packets: snapshot,
      }
    );
  };

  const copyConfig = async () => {
    await navigator.clipboard.writeText(CLAUDE_CONFIG_SNIPPET);
    setCopiedConfig(true);
    setTimeout(() => setCopiedConfig(false), 1800);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800 pb-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100">
            MCP Server Tool Simulator & Acoustic Inbox
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Execute FastMCP tool calls directly through the live 48 kHz echo/noise loopback modem
            and inspect JSON-RPC payloads.
          </p>
        </div>
        <label className="flex items-center gap-2.5 text-xs font-medium text-slate-300 cursor-pointer select-none bg-[#0F141E] border border-slate-800 px-3 py-2 rounded-md">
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

      {/* Interactive MCP Tool Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Tool 1: send_machine_packet */}
        <div className="lg:col-span-5 bg-[#0F141E] border border-slate-800 rounded-md p-5 flex flex-col justify-between">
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
                    className="w-full bg-[#07090E] border border-slate-700 rounded px-3 py-2 text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-cyan-500"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">priority</label>
                  <select
                    value={priority}
                    onChange={(e) => setPriority(Number(e.target.value) as PacketPriority)}
                    className="w-full bg-[#07090E] border border-slate-700 rounded px-2.5 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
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
                  className="w-full bg-[#07090E] border border-slate-700 rounded px-3 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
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
            className="mt-5 w-full flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 text-slate-950 rounded transition-colors whitespace-nowrap"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Invoke send_machine_packet</span>
          </button>
        </div>

        {/* Tool 2: broadcast_human_morse */}
        <div className="lg:col-span-4 bg-[#0F141E] border border-slate-800 rounded-md p-5 flex flex-col justify-between">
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
                className="w-full bg-[#07090E] border border-slate-700 rounded px-3 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-amber-500 resize-none"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={handleBroadcastMorse}
            className="mt-5 w-full flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded transition-colors whitespace-nowrap"
          >
            <Radio className="w-3.5 h-3.5" />
            <span>Invoke broadcast_human_morse</span>
          </button>
        </div>

        {/* Tool 3: read_acoustic_inbox */}
        <div className="lg:col-span-3 bg-[#0F141E] border border-slate-800 rounded-md p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-1">
              <h2 className="text-sm font-mono font-semibold text-emerald-300">
                read_acoustic_inbox
              </h2>
              <span className="text-xs font-mono text-slate-500">Resource</span>
            </div>
            <p className="text-xs text-slate-400 mb-4">
              Poll the async RX queue for recent CRC-8 validated packets decoded from nearby
              transmitters.
            </p>

            <div className="bg-[#07090E] border border-slate-800 rounded p-3">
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
              className="w-full flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 rounded transition-colors whitespace-nowrap"
            >
              <Inbox className="w-3.5 h-3.5 text-emerald-400" />
              <span>Poll Inbox</span>
            </button>
            <button
              type="button"
              onClick={() => handleReadInbox(true)}
              className="w-full flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium bg-transparent hover:bg-slate-800/70 text-slate-400 hover:text-slate-200 border border-slate-800 rounded transition-colors whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Poll & Flush</span>
            </button>
          </div>
        </div>
      </div>

      {/* Live Decoded Inbox Table + JSON-RPC Log + Client Config */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 space-y-5">
          {/* Decoded Packet Table */}
          <div className="bg-[#0F141E] border border-slate-800 rounded-md overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-medium text-slate-100">Decoded Acoustic Inbox</h3>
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
                    <tr className="border-b border-slate-800 text-[11px] font-mono text-slate-400 bg-[#07090E]">
                      <th className="py-2.5 px-3 font-medium">Time</th>
                      <th className="py-2.5 px-3 font-medium">Mode</th>
                      <th className="py-2.5 px-3 font-medium">Target</th>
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
                        <td className="py-2.5 px-3 text-slate-300 whitespace-nowrap">
                          {pkt.targetId === 0 ? '0 (BCAST)' : `Node ${pkt.targetId}`}
                        </td>
                        <td className="py-2.5 px-3 text-cyan-300 max-w-[220px] truncate">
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
          <div className="bg-[#0F141E] border border-slate-800 rounded-md overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-medium text-slate-100">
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
            <pre className="p-4 text-xs font-mono text-slate-300 bg-[#07090E] overflow-x-auto leading-relaxed">
              {CLAUDE_CONFIG_SNIPPET}
            </pre>
          </div>
        </div>

        {/* Live MCP Tool Call Trace */}
        <div className="lg:col-span-5 bg-[#0F141E] border border-slate-800 rounded-md overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-medium text-slate-100">Tool Call JSON Trace</h3>
            <span className="text-xs font-mono text-slate-400">{traces.length} calls</span>
          </div>
          <div className="p-4 space-y-3 overflow-y-auto max-h-[540px] flex-1 bg-[#07090E]">
            {traces.length === 0 ? (
              <div className="text-xs text-slate-500 text-center py-12">
                Invoke any MCP tool on the left to inspect structured request and response
                envelopes.
              </div>
            ) : (
              traces.map((tr) => (
                <div
                  key={tr.id}
                  className="border border-slate-800 rounded bg-[#0F141E] p-3 text-[11px] font-mono"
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
