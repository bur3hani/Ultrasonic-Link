import React, { useEffect, useRef, useState } from 'react';
import {
  HOP_FREQUENCIES_HZ,
  LoopbackResult,
  SAMPLE_RATE,
} from '../dsp/acousticModem';

interface SignalScopePanelProps {
  result: LoopbackResult;
  selectedSymbolIdx: number | null;
  onSelectSymbol: (idx: number | null) => void;
}

type ScopeTab = 'goertzel' | 'sync_ncc' | 'waveform';

export const SignalScopePanel: React.FC<SignalScopePanelProps> = ({
  result,
  selectedSymbolIdx,
  onSelectSymbol,
}) => {
  const [tab, setTab] = useState<ScopeTab>('goertzel');
  const scopeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Draw Sync Chirp NCC or Time-Domain Waveform canvas
  useEffect(() => {
    if (tab === 'goertzel') return;
    const canvas = scopeCanvasRef.current;
    if (!canvas) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(300, Math.floor(rect.width));
    const height = Math.max(170, Math.floor(rect.height));
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#07090E';
    ctx.fillRect(0, 0, width, height);

    const left = 54;
    const right = 16;
    const top = 16;
    const bottom = 24;
    const plotW = width - left - right;
    const plotH = height - top - bottom;

    // Subtle coordinate grid
    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = top + (plotH * i) / 4;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(left + plotW, y);
      ctx.stroke();
    }

    if (tab === 'sync_ncc') {
      const trace = result.nccTrace;
      const maxVal = 1.05;
      const threshold = 0.28;

      // Y axis labels
      ctx.font = '400 10px "IBM Plex Mono", monospace';
      ctx.fillStyle = '#64748B';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText('1.00', left - 8, top);
      ctx.fillText('0.50', left - 8, top + plotH * 0.5);
      ctx.fillText('0.00', left - 8, top + plotH);

      // Threshold dashed line
      const thY = top + plotH * (1 - threshold / maxVal);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.75)';
      ctx.beginPath();
      ctx.moveTo(left, thY);
      ctx.lineTo(left + plotW, thY);
      ctx.stroke();
      ctx.fillStyle = '#F59E0B';
      ctx.textAlign = 'left';
      ctx.fillText('Wake Threshold (0.28)', left + 8, thY - 9);
      ctx.restore();

      // NCC curve
      if (trace.length > 1) {
        ctx.strokeStyle = '#06B6D4';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (let i = 0; i < trace.length; i++) {
          const x = left + (i / (trace.length - 1)) * plotW;
          const v = Math.min(maxVal, trace[i]);
          const y = top + plotH * (1 - v / maxVal);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();

        // Highlight peak
        const totalMs = (result.receivedAudio.length / SAMPLE_RATE) * 1000;
        if (result.nccPeak > 0 && totalMs > 0) {
          const px = left + (result.nccPeakMs / totalMs) * plotW;
          const py = top + plotH * (1 - Math.min(maxVal, result.nccPeak) / maxVal);
          ctx.fillStyle = '#10B981';
          ctx.beginPath();
          ctx.arc(px, py, 3.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.font = '500 11px "IBM Plex Mono", monospace';
          ctx.textAlign = 'left';
          ctx.fillText(
            `Peak NCC ${result.nccPeak.toFixed(3)} @ ${result.nccPeakMs.toFixed(1)} ms`,
            Math.min(px + 8, left + plotW - 190),
            Math.max(top + 10, py)
          );
        }
      }
    } else if (tab === 'waveform') {
      const rx = result.receivedAudio;
      const tx = result.encoded.waveform;
      const midY = top + plotH / 2;

      ctx.font = '400 10px "IBM Plex Mono", monospace';
      ctx.fillStyle = '#64748B';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText('+1.0', left - 8, top);
      ctx.fillText('0.0', left - 8, midY);
      ctx.fillText('-1.0', left - 8, top + plotH);

      const drawEnvelope = (buf: Float32Array, color: string) => {
        const cols = Math.floor(plotW);
        const step = Math.max(1, Math.floor(buf.length / cols));
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let c = 0; c < cols; c++) {
          let minV = 1;
          let maxV = -1;
          const start = c * step;
          const end = Math.min(buf.length, start + step);
          for (let j = start; j < end; j++) {
            const s = buf[j];
            if (s < minV) minV = s;
            if (s > maxV) maxV = s;
          }
          const x = left + c;
          const y1 = midY - maxV * (plotH * 0.46);
          const y2 = midY - minV * (plotH * 0.46);
          ctx.moveTo(x, y1);
          ctx.lineTo(x, y2);
        }
        ctx.stroke();
      };

      drawEnvelope(rx, 'rgba(6, 182, 212, 0.55)');
      drawEnvelope(tx, 'rgba(245, 158, 11, 0.45)');

      // Legend
      ctx.font = '500 10px "IBM Plex Mono", monospace';
      ctx.textAlign = 'right';
      ctx.fillStyle = '#06B6D4';
      ctx.fillText('RX (Echo + AWGN)', left + plotW - 118, top + 10);
      ctx.fillStyle = '#F59E0B';
      ctx.fillText('TX (Clean)', left + plotW - 6, top + 10);
    }

    // Bottom time label
    const totalMs = (result.receivedAudio.length / SAMPLE_RATE) * 1000;
    ctx.font = '400 10px "IBM Plex Mono", monospace';
    ctx.fillStyle = '#64748B';
    ctx.textAlign = 'left';
    ctx.fillText('0 ms', left, top + plotH + 12);
    ctx.textAlign = 'right';
    ctx.fillText(`${totalMs.toFixed(0)} ms`, left + plotW, top + plotH + 12);
  }, [tab, result]);

  const diagnostics = result.decodedPacket?.symbolDiagnostics ?? [];
  const activeIdx =
    selectedSymbolIdx !== null && selectedSymbolIdx < diagnostics.length
      ? selectedSymbolIdx
      : diagnostics.length > 0
      ? 0
      : null;
  const activeDiag = activeIdx !== null ? diagnostics[activeIdx] : null;
  const activeMeta =
    activeIdx !== null && activeIdx < result.encoded.symbolMeta.length
      ? result.encoded.symbolMeta[activeIdx]
      : null;

  return (
    <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 shadow-xl backdrop-blur-md">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div className="flex items-center gap-1 p-1 bg-slate-950 border border-slate-800 rounded-xl">
          <button
            type="button"
            onClick={() => setTab('goertzel')}
            className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap shrink-0 transition-colors ${
              tab === 'goertzel'
                ? 'bg-slate-800 text-cyan-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Goertzel 4-Band Matrix
          </button>
          <button
            type="button"
            onClick={() => setTab('sync_ncc')}
            className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap shrink-0 transition-colors ${
              tab === 'sync_ncc'
                ? 'bg-slate-800 text-cyan-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Sync Chirp NCC
          </button>
          <button
            type="button"
            onClick={() => setTab('waveform')}
            className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap shrink-0 transition-colors ${
              tab === 'waveform'
                ? 'bg-slate-800 text-cyan-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Time Waveform
          </button>
        </div>

        <div className="text-xs font-mono tabular-nums text-slate-400 flex items-center gap-2">
          <span>48.0 kHz</span>
          <span aria-hidden="true">·</span>
          <span>10 ms / symbol</span>
          <span aria-hidden="true">·</span>
          <span>3 ms Hanning taper</span>
        </div>
      </div>

      {tab === 'goertzel' ? (
        diagnostics.length === 0 ? (
          <div className="h-[190px] flex flex-col items-center justify-center text-center bg-[#07090E] border border-slate-800 rounded text-sm text-slate-400 px-4">
            <p className="text-slate-300 font-medium">No Ultrasonic Symbols Decoded</p>
            <p className="text-xs text-slate-500 mt-1 max-w-md">
              Mode 11 (Human Audible Only) transmits purely on 900 Hz, or channel SNR dropped below
              the Sync Chirp detection threshold (NCC &lt; 0.28).
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Interactive Symbol Hop Grid */}
            <div className="lg:col-span-8 bg-[#07090E] border border-slate-800 rounded p-3 overflow-x-auto">
              <div className="flex items-center justify-between text-[11px] font-mono text-slate-400 mb-2">
                <span>
                  Cyclic Frequency Hopping Sequence (click or hover any symbol to inspect Goertzel
                  bins)
                </span>
                <span className="tabular-nums text-slate-300">
                  {diagnostics.length} symbols · {result.symbolErrorCount} errors
                </span>
              </div>
              <div className="flex items-end gap-1 min-w-max pb-1">
                {diagnostics.slice(0, 64).map((diag) => {
                  const txSym = result.encoded.symbols[diag.index];
                  const isMismatch = txSym !== undefined && txSym !== diag.decodedSymbol;
                  const meta = result.encoded.symbolMeta[diag.index];
                  const isSelected = activeIdx === diag.index;
                  const roleAccent =
                    meta?.role === 'header'
                      ? 'text-amber-300'
                      : meta?.role === 'eof'
                      ? 'text-rose-300'
                      : meta?.role === 'crc8'
                      ? 'text-emerald-300'
                      : 'text-cyan-300';

                  return (
                    <button
                      key={diag.index}
                      type="button"
                      onMouseEnter={() => onSelectSymbol(diag.index)}
                      onClick={() => onSelectSymbol(diag.index)}
                      className={`flex flex-col items-center p-1 rounded border transition-colors ${
                        isSelected
                          ? 'bg-slate-800 border-cyan-400'
                          : isMismatch
                          ? 'bg-rose-950/50 border-rose-500/60'
                          : 'bg-[#0F141E] border-slate-800/80 hover:border-slate-600'
                      }`}
                    >
                      {/* 4 Frequency Rows (19.6k top -> 18.4k bottom) */}
                      <div className="flex flex-col gap-0.5 mb-1">
                        {[3, 2, 1, 0].map((bin) => {
                          const maxP = Math.max(...diag.powers, 1e-12);
                          const ratio = diag.powers[bin] / maxP;
                          const isWinner = bin === diag.detectedBin;
                          return (
                            <div
                              key={bin}
                              className="w-4 h-2.5 rounded-[1px]"
                              style={{
                                backgroundColor: isWinner
                                  ? isMismatch
                                    ? '#F43F5E'
                                    : '#06B6D4'
                                  : `rgba(148, 163, 184, ${0.08 + ratio * 0.45})`,
                              }}
                            />
                          );
                        })}
                      </div>
                      <span className={`text-[10px] font-mono tabular-nums ${roleAccent}`}>
                        {diag.decodedSymbol.toString(2).padStart(2, '0')}
                      </span>
                    </button>
                  );
                })}
                {diagnostics.length > 64 && (
                  <span className="text-[11px] font-mono text-slate-500 px-2 self-center">
                    +{diagnostics.length - 64} more
                  </span>
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-4 text-[11px] font-mono text-slate-400">
                <span>
                  <span className="text-amber-300">Header</span> (0–3)
                </span>
                <span>
                  <span className="text-cyan-300">Payload</span> (2-bit Morse)
                </span>
                <span>
                  <span className="text-rose-300">EOF</span> (11)
                </span>
                <span>
                  <span className="text-emerald-300">CRC-8</span> (4 sym)
                </span>
              </div>
            </div>

            {/* Selected Symbol Goertzel Power Inspector */}
            <div className="lg:col-span-4 bg-[#07090E] border border-slate-800 rounded p-3 flex flex-col justify-between">
              {activeDiag ? (
                <>
                  <div className="flex items-center justify-between text-xs font-mono mb-2">
                    <span className="text-slate-200 font-medium">
                      Symbol #{activeDiag.index} · {activeMeta?.role?.toUpperCase() ?? 'RX'}
                    </span>
                    <span className="text-cyan-400 tabular-nums">
                      SNR {activeDiag.snrDb.toFixed(1)} dB
                    </span>
                  </div>
                  <div className="space-y-2">
                    {HOP_FREQUENCIES_HZ.map((freq, binIdx) => {
                      const maxP = Math.max(...activeDiag.powers, 1e-12);
                      const pct = Math.max(2, (activeDiag.powers[binIdx] / maxP) * 100);
                      const db = 10 * Math.log10(Math.max(activeDiag.powers[binIdx], 1e-12));
                      const isWinner = binIdx === activeDiag.detectedBin;
                      return (
                        <div key={freq} className="space-y-0.5">
                          <div className="flex justify-between text-[11px] font-mono tabular-nums">
                            <span className={isWinner ? 'text-cyan-300 font-medium' : 'text-slate-400'}>
                              {(freq / 1000).toFixed(1)} kHz {isWinner ? '← LOCK' : ''}
                            </span>
                            <span className="text-slate-400">{db.toFixed(1)} dB</span>
                          </div>
                          <div className="h-2 bg-slate-900 rounded-xs overflow-hidden">
                            <div
                              className={`h-full transition-all duration-150 ${
                                isWinner ? 'bg-cyan-400' : 'bg-slate-600'
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="mt-3 pt-2 border-t border-slate-800 text-[11px] font-mono tabular-nums text-slate-400 flex justify-between">
                    <span>
                      Un-hop: ({activeDiag.detectedBin} - {activeDiag.index}) mod 4
                    </span>
                    <span className="text-slate-100 font-semibold">
                      → {activeDiag.decodedSymbol.toString(2).padStart(2, '0')}
                    </span>
                  </div>
                </>
              ) : null}
            </div>
          </div>
        )
      ) : (
        <div className="w-full h-[190px] bg-[#07090E] border border-slate-800 rounded overflow-hidden">
          <canvas ref={scopeCanvasRef} className="w-full h-full block" />
        </div>
      )}
    </div>
  );
};
