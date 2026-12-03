import React from 'react';
import { CHAR_TO_MORSE } from '../dsp/acousticModem';

const JSON_EXTRA_KEYS = ['{', '}', '[', ']', '"', ':', ',', '.', '-', '_', '/', '*', '#', '%', '@'];

export const ProtocolSpecView: React.FC = () => {
  return (
    <div className="space-y-6">
      <div className="border-b border-slate-800 pb-4">
        <h1 className="text-2xl font-bold tracking-tight text-white">
          Tri-Band Hybrid Off-Grid Acoustic Protocol Specification
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Physical-layer RF-inspired acoustic framing combining &lt;20 Hz Earth-Pulse &amp;
          infrasound wake synchronization, 900 Hz audible Morse alerting, and 48,000 Hz ultrasonic
          4-MFSK data bursts.
        </p>
      </div>

      {/* Spectrum Allocation SVG Diagram */}
      <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <h2 className="text-sm font-bold text-white">
            1. Tri-Band Acoustic Spectrum Allocation (&lt;20 Hz · 900 Hz · 18.4–19.6 kHz)
          </h2>
          <span className="text-xs font-mono text-slate-400 tabular-nums">
            100 Hz decimated ELF/Infrasound · 48,000 Hz PCM Audio
          </span>
        </div>

        <div className="bg-slate-950 border border-slate-800 rounded-xl p-4 overflow-x-auto">
          <svg viewBox="0 0 920 205" className="w-full min-w-[680px] h-auto">
            {/* Baseline axis */}
            <line x1="40" y1="150" x2="890" y2="150" stroke="#334155" strokeWidth="1" />

            {/* Tick marks */}
            {[
              { x: 40, label: '0.2 Hz' },
              { x: 112, label: '16 Hz' },
              { x: 205, label: '900 Hz' },
              { x: 350, label: '6 kHz' },
              { x: 500, label: '12 kHz' },
              { x: 645, label: '18.0 kHz' },
              { x: 765, label: '20.0 kHz' },
              { x: 885, label: '24 kHz' },
            ].map((t) => (
              <g key={t.label}>
                <line x1={t.x} y1="150" x2={t.x} y2="157" stroke="#475569" strokeWidth="1" />
                <text
                  x={t.x}
                  y="173"
                  fill="#94A3B8"
                  fontSize="10"
                  fontFamily="IBM Plex Mono, monospace"
                  textAnchor="middle"
                >
                  {t.label}
                </text>
              </g>
            ))}

            {/* Band 1: Infrasound & Earth Pulse (< 20 Hz) */}
            <rect
              x="40"
              y="46"
              width="76"
              height="104"
              fill="rgba(16, 185, 129, 0.18)"
              stroke="#10B981"
              strokeWidth="1.5"
            />
            <text
              x="78"
              y="26"
              fill="#6EE7B7"
              fontSize="10"
              fontFamily="IBM Plex Mono, monospace"
              textAnchor="middle"
            >
              Earth-Pulse (&lt;20 Hz)
            </text>
            <text
              x="78"
              y="39"
              fill="#94A3B8"
              fontSize="9"
              fontFamily="IBM Plex Mono, monospace"
              textAnchor="middle"
            >
              0.2 / 7.83 / 14 Hz
            </text>

            {/* Band 2: Human Audible Band (900 Hz) */}
            <rect
              x="187"
              y="56"
              width="36"
              height="94"
              fill="rgba(245, 158, 11, 0.22)"
              stroke="#F59E0B"
              strokeWidth="1.5"
            />
            <text
              x="205"
              y="44"
              fill="#FCD34D"
              fontSize="10"
              fontFamily="IBM Plex Mono, monospace"
              textAnchor="middle"
            >
              Human Morse (900 Hz)
            </text>

            {/* Ambient Speech / Music Exclusion Zone */}
            <rect
              x="246"
              y="112"
              width="375"
              height="38"
              fill="rgba(51, 65, 85, 0.18)"
              stroke="#334155"
              strokeDasharray="4 4"
            />
            <text
              x="433"
              y="135"
              fill="#64748B"
              fontSize="10"
              fontFamily="IBM Plex Sans, sans-serif"
              textAnchor="middle"
            >
              Ambient Speech &amp; Noise Exclusion Zone (Rejected by 4th-Order Ultrasonic BPF)
            </text>

            {/* Band 3: Ultrasonic Machine Band (18.0 - 20.0 kHz) */}
            <rect
              x="645"
              y="44"
              width="120"
              height="106"
              fill="rgba(6, 182, 212, 0.1)"
              stroke="#06B6D4"
              strokeDasharray="3 3"
            />
            <line x1="647" y1="142" x2="763" y2="56" stroke="#10B981" strokeWidth="1.5" />
            <text
              x="705"
              y="26"
              fill="#67E8F9"
              fontSize="10"
              fontFamily="IBM Plex Mono, monospace"
              textAnchor="middle"
            >
              Machine Band (18.0 – 20.0 kHz)
            </text>

            {[
              { x: 669, f: '18.4' },
              { x: 693, f: '18.8' },
              { x: 717, f: '19.2' },
              { x: 741, f: '19.6' },
            ].map((c) => (
              <g key={c.f}>
                <rect
                  x={c.x - 6}
                  y="60"
                  width="12"
                  height="90"
                  fill="rgba(6, 182, 212, 0.45)"
                  stroke="#22D3EE"
                  strokeWidth="1"
                />
                <text
                  x={c.x}
                  y="53"
                  fill="#CFFAFE"
                  fontSize="9"
                  fontFamily="IBM Plex Mono, monospace"
                  textAnchor="middle"
                >
                  {c.f}
                </text>
              </g>
            ))}

            <text
              x="460"
              y="194"
              fill="#94A3B8"
              fontSize="10"
              fontFamily="IBM Plex Mono, monospace"
              textAnchor="middle"
            >
              &lt;20 Hz uses external MEMS barometer/geophone (100 Hz) · 900 Hz &amp; 18–20 kHz use
              standard 48 kHz audio I/O
            </text>
          </svg>
        </div>
      </div>

      {/* Frame Structure & Header Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 space-y-4 shadow-xl">
          <h2 className="text-sm font-bold text-white">
            2. Packet Frame &amp; 1-Byte Header Layout
          </h2>

          <div className="grid grid-cols-5 gap-1.5 text-center font-mono text-xs">
            <div className="bg-emerald-950/50 border border-emerald-700/60 rounded-xl p-2.5">
              <div className="text-emerald-300 font-semibold">Sync Chirp</div>
              <div className="text-[11px] text-slate-400 mt-0.5">20 ms + 10 ms</div>
            </div>
            <div className="bg-amber-950/40 border border-amber-700/60 rounded-xl p-2.5">
              <div className="text-amber-300 font-semibold">Header</div>
              <div className="text-[11px] text-slate-400 mt-0.5">1 Byte (4 sym)</div>
            </div>
            <div className="bg-cyan-950/40 border border-cyan-700/60 rounded-xl p-2.5">
              <div className="text-cyan-300 font-semibold">Payload</div>
              <div className="text-[11px] text-slate-400 mt-0.5">N × 2-bit Morse</div>
            </div>
            <div className="bg-rose-950/40 border border-rose-700/60 rounded-xl p-2.5">
              <div className="text-rose-300 font-semibold">EOF</div>
              <div className="text-[11px] text-slate-400 mt-0.5">Symbol 11</div>
            </div>
            <div className="bg-emerald-950/40 border border-emerald-700/60 rounded-xl p-2.5">
              <div className="text-emerald-300 font-semibold">CRC-8</div>
              <div className="text-[11px] text-slate-400 mt-0.5">1 Byte (4 sym)</div>
            </div>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-xl p-4">
            <div className="text-xs font-mono text-slate-400 mb-2.5">
              Header Byte (MSB → LSB, transmitted as four 2-bit symbols)
            </div>
            <div className="grid grid-cols-8 gap-1 text-center font-mono text-xs">
              <div className="col-span-2 bg-amber-950/50 border border-amber-700/60 rounded-lg py-2 px-1">
                <div className="text-[10px] text-slate-400">Bits 7–6</div>
                <div className="text-amber-300 font-semibold">Mode (2b)</div>
              </div>
              <div className="col-span-4 bg-cyan-950/50 border border-cyan-700/60 rounded-lg py-2 px-1">
                <div className="text-[10px] text-slate-400">Bits 5–2</div>
                <div className="text-cyan-300 font-semibold">Target Device ID (4b)</div>
              </div>
              <div className="col-span-2 bg-slate-800/80 border border-slate-600 rounded-lg py-2 px-1">
                <div className="text-[10px] text-slate-400">Bits 1–0</div>
                <div className="text-slate-200 font-semibold">Priority (2b)</div>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3 text-xs text-slate-400 font-mono">
              <div>
                <div className="text-slate-200 mb-1">Mode Bits</div>
                <div className="text-emerald-300">00 · Sync Beacon / Handoff</div>
                <div>01 · Silent M2M</div>
                <div>10 · Human Alert + M2M</div>
                <div>11 · Human Audible Only</div>
              </div>
              <div>
                <div className="text-slate-200 mb-1">Target Device ID</div>
                <div>0000 · Broadcast (All)</div>
                <div>0001–1111 · Node 1..15</div>
              </div>
              <div>
                <div className="text-slate-200 mb-1">CRC-8 Integrity</div>
                <div>Poly: 0x07 (SMBus)</div>
                <div>Covers: Header + Payload</div>
              </div>
            </div>
          </div>
        </div>

        {/* 2-Bit Morse Mapping & Frequency Hopping Math */}
        <div className="lg:col-span-5 bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 space-y-4 shadow-xl">
          <h2 className="text-sm font-bold text-white">
            3. 2-Bit Encoding &amp; Echo-Resilient Hopping
          </h2>

          <table className="w-full text-left border-collapse text-xs font-mono">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="py-2 pr-3 font-medium">2-Bit Pair</th>
                <th className="py-2 pr-3 font-medium">Morse Element</th>
                <th className="py-2 font-medium">Protocol Role</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 text-slate-300">
              <tr>
                <td className="py-2 pr-3 text-slate-400">00</td>
                <td className="py-2 pr-3">Gap</td>
                <td className="py-2 text-slate-400">Char gap (00,00 = word space)</td>
              </tr>
              <tr>
                <td className="py-2 pr-3 text-cyan-300">01</td>
                <td className="py-2 pr-3">Dot (.)</td>
                <td className="py-2 text-slate-400">Short Morse element</td>
              </tr>
              <tr>
                <td className="py-2 pr-3 text-cyan-300">10</td>
                <td className="py-2 pr-3">Dash (-)</td>
                <td className="py-2 text-slate-400">Long Morse element</td>
              </tr>
              <tr>
                <td className="py-2 pr-3 text-rose-300">11</td>
                <td className="py-2 pr-3">EOF / Delimiter</td>
                <td className="py-2 text-slate-400">Terminates payload before CRC-8</td>
              </tr>
            </tbody>
          </table>

          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 text-xs font-mono space-y-2 text-slate-300">
            <div className="text-cyan-300 font-semibold">Cyclic Hop Mapping (100 Baud)</div>
            <div>TX carrier: f[k] = F[(s_k + k) mod 4]</div>
            <div>RX decode : s_k = (argmax_b P_Goertzel(b) - k) mod 4</div>
            <div className="text-slate-400 pt-1">
              Each 10 ms (480-sample) tone burst is tapered by a 3 ms (144-sample) Hanning
              fade-in/out window, suppressing acoustic clicks and isolating spectral energy to
              integer DFT bins (184, 188, 192, 196).
            </div>
          </div>
        </div>
      </div>

      {/* Extended JSON-Safe Morse Table */}
      <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 shadow-xl">
        <h2 className="text-sm font-bold text-white mb-3">
          4. Extended Collision-Free JSON &amp; Punctuation Morse Codes
        </h2>
        <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-8 gap-2 font-mono text-xs">
          {JSON_EXTRA_KEYS.map((ch) => (
            <div
              key={ch}
              className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 flex items-center justify-between"
            >
              <span className="text-cyan-300 font-semibold">{ch}</span>
              <span className="text-slate-400">{CHAR_TO_MORSE[ch]}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
