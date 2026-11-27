import React from 'react';
import { CHAR_TO_MORSE } from '../dsp/acousticModem';

const JSON_EXTRA_KEYS = ['{', '}', '[', ']', '"', ':', ',', '.', '-', '_', '/', '*', '#', '%', '@'];

export const ProtocolSpecView: React.FC = () => {
  return (
    <div className="space-y-6">
      <div className="border-b border-slate-800 pb-4">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-100">
          Dual-Band Hybrid Acoustic Protocol Specification
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Physical-layer RF-inspired acoustic framing operating at 48,000 Hz (Nyquist 24 kHz) for
          simultaneous ultrasonic M2M telemetry and audible human Morse alerting.
        </p>
      </div>

      {/* Spectrum Allocation SVG Diagram */}
      <div className="bg-[#0F141E] border border-slate-800 rounded-md p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <h2 className="text-sm font-semibold text-slate-100">
            1. Dual-Band Acoustic Spectrum Allocation (0 – 24.0 kHz)
          </h2>
          <span className="text-xs font-mono text-slate-400 tabular-nums">
            fs = 48,000 Hz · 400 Hz orthogonal hop spacing
          </span>
        </div>

        <div className="bg-[#07090E] border border-slate-800 rounded p-4 overflow-x-auto">
          <svg viewBox="0 0 920 190" className="w-full min-w-[680px] h-auto">
            {/* Baseline axis */}
            <line x1="40" y1="145" x2="890" y2="145" stroke="#334155" strokeWidth="1" />

            {/* Tick marks */}
            {[
              { x: 40, label: '0 Hz' },
              { x: 110, label: '900 Hz' },
              { x: 280, label: '6 kHz' },
              { x: 460, label: '12 kHz' },
              { x: 640, label: '18.0 kHz' },
              { x: 760, label: '20.0 kHz' },
              { x: 890, label: '24.0 kHz (Nyquist)' },
            ].map((t) => (
              <g key={t.label}>
                <line x1={t.x} y1="145" x2={t.x} y2="152" stroke="#475569" strokeWidth="1" />
                <text
                  x={t.x}
                  y="168"
                  fill="#94A3B8"
                  fontSize="11"
                  fontFamily="IBM Plex Mono, monospace"
                  textAnchor="middle"
                >
                  {t.label}
                </text>
              </g>
            ))}

            {/* Human Audible Band (900 Hz) */}
            <rect
              x="92"
              y="48"
              width="36"
              height="97"
              fill="rgba(245, 158, 11, 0.22)"
              stroke="#F59E0B"
              strokeWidth="1.5"
            />
            <text
              x="110"
              y="36"
              fill="#FCD34D"
              fontSize="11"
              fontFamily="IBM Plex Mono, monospace"
              textAnchor="middle"
            >
              Human Band (900 Hz · 18 WPM)
            </text>

            {/* Ambient Speech / Music Exclusion Zone */}
            <rect
              x="150"
              y="108"
              width="455"
              height="37"
              fill="rgba(51, 65, 85, 0.18)"
              stroke="#334155"
              strokeDasharray="4 4"
            />
            <text
              x="377"
              y="130"
              fill="#64748B"
              fontSize="11"
              fontFamily="IBM Plex Sans, sans-serif"
              textAnchor="middle"
            >
              Human Hearing &amp; Ambient Room Noise Band (Filtered by 4th-Order Ultrasonic Bandpass)
            </text>

            {/* Ultrasonic Sync Chirp Region (18.0 - 20.0 kHz) */}
            <rect
              x="640"
              y="42"
              width="120"
              height="103"
              fill="rgba(6, 182, 212, 0.1)"
              stroke="#06B6D4"
              strokeDasharray="3 3"
            />
            <line x1="642" y1="138" x2="758" y2="54" stroke="#10B981" strokeWidth="1.5" />
            <text
              x="700"
              y="26"
              fill="#67E8F9"
              fontSize="11"
              fontFamily="IBM Plex Mono, monospace"
              textAnchor="middle"
            >
              Machine Band (18.0 – 20.0 kHz)
            </text>

            {/* 4 Hopped Carriers: 18.4, 18.8, 19.2, 19.6 kHz */}
            {[
              { x: 664, f: '18.4' },
              { x: 688, f: '18.8' },
              { x: 712, f: '19.2' },
              { x: 736, f: '19.6' },
            ].map((c) => (
              <g key={c.f}>
                <rect
                  x={c.x - 6}
                  y="58"
                  width="12"
                  height="87"
                  fill="rgba(6, 182, 212, 0.45)"
                  stroke="#22D3EE"
                  strokeWidth="1"
                />
                <text
                  x={c.x}
                  y="51"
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
              x="700"
              y="184"
              fill="#10B981"
              fontSize="10"
              fontFamily="IBM Plex Mono, monospace"
              textAnchor="middle"
            >
              Diagonal = 20 ms Sync Chirp (18.0 → 20.0 kHz) · Bars = 4-MFSK Hop Carriers
            </text>
          </svg>
        </div>
      </div>

      {/* Frame Structure & Header Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 bg-[#0F141E] border border-slate-800 rounded-md p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-100">
            2. Packet Frame &amp; 1-Byte Header Layout
          </h2>

          {/* Frame Sequence Bar */}
          <div className="grid grid-cols-5 gap-1.5 text-center font-mono text-xs">
            <div className="bg-emerald-950/50 border border-emerald-700/60 rounded p-2.5">
              <div className="text-emerald-300 font-semibold">Sync Chirp</div>
              <div className="text-[11px] text-slate-400 mt-0.5">20 ms + 10 ms</div>
            </div>
            <div className="bg-amber-950/40 border border-amber-700/60 rounded p-2.5">
              <div className="text-amber-300 font-semibold">Header</div>
              <div className="text-[11px] text-slate-400 mt-0.5">1 Byte (4 sym)</div>
            </div>
            <div className="bg-cyan-950/40 border border-cyan-700/60 rounded p-2.5">
              <div className="text-cyan-300 font-semibold">Payload</div>
              <div className="text-[11px] text-slate-400 mt-0.5">N × 2-bit Morse</div>
            </div>
            <div className="bg-rose-950/40 border border-rose-700/60 rounded p-2.5">
              <div className="text-rose-300 font-semibold">EOF</div>
              <div className="text-[11px] text-slate-400 mt-0.5">Symbol 11</div>
            </div>
            <div className="bg-emerald-950/40 border border-emerald-700/60 rounded p-2.5">
              <div className="text-emerald-300 font-semibold">CRC-8</div>
              <div className="text-[11px] text-slate-400 mt-0.5">1 Byte (4 sym)</div>
            </div>
          </div>

          {/* 1-Byte Header Bitfield */}
          <div className="bg-[#07090E] border border-slate-800 rounded p-4">
            <div className="text-xs font-mono text-slate-400 mb-2.5">
              Header Byte (MSB → LSB, transmitted as four 2-bit symbols)
            </div>
            <div className="grid grid-cols-8 gap-1 text-center font-mono text-xs">
              <div className="col-span-2 bg-amber-950/50 border border-amber-700/60 rounded py-2 px-1">
                <div className="text-[10px] text-slate-400">Bits 7–6</div>
                <div className="text-amber-300 font-semibold">Mode (2b)</div>
              </div>
              <div className="col-span-4 bg-cyan-950/50 border border-cyan-700/60 rounded py-2 px-1">
                <div className="text-[10px] text-slate-400">Bits 5–2</div>
                <div className="text-cyan-300 font-semibold">Target Device ID (4b)</div>
              </div>
              <div className="col-span-2 bg-slate-800/80 border border-slate-600 rounded py-2 px-1">
                <div className="text-[10px] text-slate-400">Bits 1–0</div>
                <div className="text-slate-200 font-semibold">Priority (2b)</div>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3 text-xs text-slate-400 font-mono">
              <div>
                <div className="text-slate-200 mb-1">Mode Bits</div>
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
        <div className="lg:col-span-5 bg-[#0F141E] border border-slate-800 rounded-md p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-100">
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

          <div className="bg-[#07090E] border border-slate-800 rounded p-3.5 text-xs font-mono space-y-2 text-slate-300">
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
      <div className="bg-[#0F141E] border border-slate-800 rounded-md p-5">
        <h2 className="text-sm font-semibold text-slate-100 mb-3">
          4. Extended Collision-Free JSON &amp; Punctuation Morse Codes
        </h2>
        <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-8 gap-2 font-mono text-xs">
          {JSON_EXTRA_KEYS.map((ch) => (
            <div
              key={ch}
              className="bg-[#07090E] border border-slate-800 rounded px-3 py-2 flex items-center justify-between"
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
