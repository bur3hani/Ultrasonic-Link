import React, { useEffect, useRef, useState } from 'react';
import {
  DualBandSpectrogram,
  HOP_FREQUENCIES_HZ,
  HUMAN_TONE_HZ,
} from '../dsp/acousticModem';

interface SpectrogramCanvasProps {
  spectrogram: DualBandSpectrogram | null;
  playProgress: number | null; // 0..1 while playing
  syncPeakMs: number | null;
  durationMs: number;
  selectedSymbolStartMs: number | null;
}

/** Map dB value (-78 dB .. -14 dB) to a calibrated scientific obsidian-cyan-amber ramp. */
function dbToRgb(db: number, mode: 'ultra' | 'human'): [number, number, number] {
  const minDb = -74;
  const maxDb = -16;
  const t = Math.max(0, Math.min(1, (db - minDb) / (maxDb - minDb)));

  if (mode === 'human') {
    // Obsidian -> Deep Amber -> Bright Telemetry Gold
    if (t < 0.35) {
      const k = t / 0.35;
      return [Math.round(7 + k * 42), Math.round(9 + k * 24), Math.round(14 + k * 4)];
    }
    if (t < 0.75) {
      const k = (t - 0.35) / 0.4;
      return [Math.round(49 + k * 196), Math.round(33 + k * 125), Math.round(18 - k * 7)];
    }
    const k = (t - 0.75) / 0.25;
    return [Math.round(245 + k * 10), Math.round(158 + k * 88), Math.round(11 + k * 210)];
  }

  // Ultrasonic: Obsidian -> Deep Slate Blue -> Laser Cyan -> Warm White Peak
  if (t < 0.32) {
    const k = t / 0.32;
    return [Math.round(7 + k * 8), Math.round(9 + k * 34), Math.round(14 + k * 56)];
  }
  if (t < 0.72) {
    const k = (t - 0.32) / 0.4;
    return [Math.round(15 - k * 9), Math.round(43 + k * 139), Math.round(70 + k * 142)];
  }
  const k = (t - 0.72) / 0.28;
  return [Math.round(6 + k * 238), Math.round(182 + k * 68), Math.round(212 + k * 40)];
}

export const SpectrogramCanvas: React.FC<SpectrogramCanvasProps> = ({
  spectrogram,
  playProgress,
  syncPeakMs,
  durationMs,
  selectedSymbolStartMs,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [probe, setProbe] = useState<{
    x: number;
    y: number;
    timeMs: number;
    freqHz: number;
    db: number;
    band: 'Ultrasonic M2M' | 'Human Morse';
  } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !spectrogram) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(320, Math.floor(rect.width));
    const height = Math.max(260, Math.floor(rect.height));

    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    // Clear canvas
    ctx.fillStyle = '#07090E';
    ctx.fillRect(0, 0, width, height);

    const leftPad = 62;
    const rightPad = 16;
    const topPad = 24;
    const bottomPad = 26;
    const bandGap = 24;

    const plotW = width - leftPad - rightPad;
    const totalPlotH = height - topPad - bottomPad - bandGap;
    const ultraH = Math.floor(totalPlotH * 0.68);
    const humanH = totalPlotH - ultraH;
    const ultraTop = topPad;
    const humanTop = topPad + ultraH + bandGap;

    const { timeSteps, ultraBins, humanBins, ultraDb, humanDb, ultraFreqsHz, humanFreqsHz } =
      spectrogram;

    // Render Ultrasonic Band heatmap via offscreen ImageData for crisp speed
    const drawHeatmap = (
      dbData: Float32Array,
      bins: number,
      x0: number,
      y0: number,
      w: number,
      h: number,
      mode: 'ultra' | 'human'
    ) => {
      const off = document.createElement('canvas');
      off.width = timeSteps;
      off.height = bins;
      const octx = off.getContext('2d');
      if (!octx) return;
      const img = octx.createImageData(timeSteps, bins);
      for (let t = 0; t < timeSteps; t++) {
        for (let b = 0; b < bins; b++) {
          const val = dbData[t * bins + b];
          const [r, g, bl] = dbToRgb(val, mode);
          // High frequency at top (row 0 = highest bin)
          const row = bins - 1 - b;
          const idx = (row * timeSteps + t) * 4;
          img.data[idx] = r;
          img.data[idx + 1] = g;
          img.data[idx + 2] = bl;
          img.data[idx + 3] = 255;
        }
      }
      octx.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(off, x0, y0, w, h);
    };

    drawHeatmap(ultraDb, ultraBins, leftPad, ultraTop, plotW, ultraH, 'ultra');
    drawHeatmap(humanDb, humanBins, leftPad, humanTop, plotW, humanH, 'human');

    // Frame borders
    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 1;
    ctx.strokeRect(leftPad + 0.5, ultraTop + 0.5, plotW - 1, ultraH - 1);
    ctx.strokeRect(leftPad + 0.5, humanTop + 0.5, plotW - 1, humanH - 1);

    // Band section titles
    ctx.font = '500 11px "IBM Plex Mono", monospace';
    ctx.fillStyle = '#94A3B8';
    ctx.textAlign = 'left';
    ctx.fillText('Machine Band (17.8 – 20.2 kHz · 4-MFSK Hopping)', leftPad, ultraTop - 8);
    ctx.fillText('Human Band (500 – 1,300 Hz · 900 Hz 18 WPM Morse)', leftPad, humanTop - 8);

    // Ultrasonic frequency calibration rails (18.4, 18.8, 19.2, 19.6 kHz)
    const uMin = ultraFreqsHz[0];
    const uMax = ultraFreqsHz[ultraFreqsHz.length - 1];
    ctx.save();
    ctx.setLineDash([3, 4]);
    ctx.font = '400 10px "IBM Plex Mono", monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (const freq of HOP_FREQUENCIES_HZ) {
      const frac = (freq - uMin) / (uMax - uMin);
      const y = ultraTop + ultraH - frac * ultraH;
      ctx.strokeStyle = 'rgba(6, 182, 212, 0.28)';
      ctx.beginPath();
      ctx.moveTo(leftPad, y);
      ctx.lineTo(leftPad + plotW, y);
      ctx.stroke();

      ctx.fillStyle = '#67E8F9';
      ctx.fillText(`${(freq / 1000).toFixed(1)}k`, leftPad - 8, y);
    }

    // Human 900 Hz rail
    const hMin = humanFreqsHz[0];
    const hMax = humanFreqsHz[humanFreqsHz.length - 1];
    const hFrac = (HUMAN_TONE_HZ - hMin) / (hMax - hMin);
    const hy = humanTop + humanH - hFrac * humanH;
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.32)';
    ctx.beginPath();
    ctx.moveTo(leftPad, hy);
    ctx.lineTo(leftPad + plotW, hy);
    ctx.stroke();

    ctx.fillStyle = '#FCD34D';
    ctx.fillText('900Hz', leftPad - 8, hy);
    ctx.restore();

    // Time axis ticks
    ctx.font = '400 10px "IBM Plex Mono", monospace';
    ctx.fillStyle = '#64748B';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const maxTime = spectrogram.timeAxisMs[spectrogram.timeAxisMs.length - 1] || durationMs;
    const tickCount = 8;
    for (let i = 0; i <= tickCount; i++) {
      const frac = i / tickCount;
      const x = leftPad + frac * plotW;
      const ms = frac * maxTime;
      ctx.fillStyle = '#334155';
      ctx.fillRect(x, humanTop + humanH, 1, 4);
      ctx.fillStyle = '#64748B';
      ctx.fillText(`${ms.toFixed(0)} ms`, x, humanTop + humanH + 7);
    }

    // Sync chirp lock marker
    if (syncPeakMs !== null && syncPeakMs > 0 && maxTime > 0) {
      const sx = leftPad + (syncPeakMs / maxTime) * plotW;
      if (sx >= leftPad && sx <= leftPad + plotW) {
        ctx.save();
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.75)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(sx, ultraTop);
        ctx.lineTo(sx, ultraTop + ultraH);
        ctx.stroke();
        ctx.fillStyle = '#10B981';
        ctx.font = '500 10px "IBM Plex Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText('Sync Lock', Math.min(sx + 4, leftPad + plotW - 64), ultraTop + 12);
        ctx.restore();
      }
    }

    // Highlight selected symbol window from Frame Inspector
    if (selectedSymbolStartMs !== null && maxTime > 0) {
      const x1 = leftPad + (selectedSymbolStartMs / maxTime) * plotW;
      const x2 = leftPad + ((selectedSymbolStartMs + 10) / maxTime) * plotW;
      ctx.fillStyle = 'rgba(248, 250, 252, 0.16)';
      ctx.fillRect(x1, ultraTop, Math.max(2, x2 - x1), ultraH);
      ctx.strokeStyle = '#F8FAFC';
      ctx.lineWidth = 1;
      ctx.strokeRect(x1, ultraTop, Math.max(2, x2 - x1), ultraH);
    }

    // Live audio playhead cursor
    if (playProgress !== null && playProgress > 0 && playProgress < 1) {
      const px = leftPad + playProgress * plotW;
      ctx.strokeStyle = '#F8FAFC';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, ultraTop);
      ctx.lineTo(px, humanTop + humanH);
      ctx.stroke();
    }

    // Crosshair lines when hovering
    if (probe) {
      ctx.save();
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.35)';
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(probe.x, ultraTop);
      ctx.lineTo(probe.x, humanTop + humanH);
      ctx.moveTo(leftPad, probe.y);
      ctx.lineTo(leftPad + plotW, probe.y);
      ctx.stroke();
      ctx.restore();
    }
  }, [spectrogram, playProgress, syncPeakMs, durationMs, selectedSymbolStartMs, probe]);

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || !spectrogram) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const leftPad = 62;
    const rightPad = 16;
    const topPad = 24;
    const bottomPad = 26;
    const bandGap = 24;
    const plotW = rect.width - leftPad - rightPad;
    const totalPlotH = rect.height - topPad - bottomPad - bandGap;
    const ultraH = Math.floor(totalPlotH * 0.68);
    const humanH = totalPlotH - ultraH;
    const ultraTop = topPad;
    const humanTop = topPad + ultraH + bandGap;

    if (x < leftPad || x > leftPad + plotW) {
      setProbe(null);
      return;
    }

    const tFrac = Math.max(0, Math.min(1, (x - leftPad) / plotW));
    const tIdx = Math.min(spectrogram.timeSteps - 1, Math.floor(tFrac * spectrogram.timeSteps));
    const timeMs = spectrogram.timeAxisMs[tIdx] ?? 0;

    if (y >= ultraTop && y <= ultraTop + ultraH) {
      const fFrac = 1 - (y - ultraTop) / ultraH;
      const bIdx = Math.min(
        spectrogram.ultraBins - 1,
        Math.max(0, Math.floor(fFrac * spectrogram.ultraBins))
      );
      setProbe({
        x,
        y,
        timeMs,
        freqHz: spectrogram.ultraFreqsHz[bIdx],
        db: spectrogram.ultraDb[tIdx * spectrogram.ultraBins + bIdx],
        band: 'Ultrasonic M2M',
      });
    } else if (y >= humanTop && y <= humanTop + humanH) {
      const fFrac = 1 - (y - humanTop) / humanH;
      const bIdx = Math.min(
        spectrogram.humanBins - 1,
        Math.max(0, Math.floor(fFrac * spectrogram.humanBins))
      );
      setProbe({
        x,
        y,
        timeMs,
        freqHz: spectrogram.humanFreqsHz[bIdx],
        db: spectrogram.humanDb[tIdx * spectrogram.humanBins + bIdx],
        band: 'Human Morse',
      });
    } else {
      setProbe(null);
    }
  };

  return (
    <div className="relative w-full h-[360px] bg-[#07090E] border border-slate-800 rounded-md overflow-hidden">
      <canvas
        ref={canvasRef}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setProbe(null)}
        className="w-full h-full block cursor-crosshair"
      />
      {/* Calibrated Colorbar Legend */}
      <div className="pointer-events-none absolute top-2 right-4 flex items-center gap-3 text-[11px] font-mono tabular-nums text-slate-400">
        <span className="flex items-center gap-1.5">
          <span className="inline-block w-14 h-2 rounded-xs bg-gradient-to-r from-[#07090E] via-[#06B6D4] to-[#F8FAFC] border border-slate-700" />
          <span>-74 to -16 dB</span>
        </span>
      </div>

      {/* Live Crosshair Coordinate HUD */}
      {probe && (
        <div className="pointer-events-none absolute bottom-8 right-4 bg-[#0F141E]/95 border border-slate-700 px-2.5 py-1.5 rounded text-[11px] font-mono tabular-nums text-slate-200 flex items-center gap-3">
          <span className={probe.band === 'Ultrasonic M2M' ? 'text-cyan-400' : 'text-amber-400'}>
            {probe.band}
          </span>
          <span>t = {probe.timeMs.toFixed(1)} ms</span>
          <span>
            f ={' '}
            {probe.freqHz >= 1000
              ? `${(probe.freqHz / 1000).toFixed(2)} kHz`
              : `${probe.freqHz} Hz`}
          </span>
          <span>{probe.db.toFixed(1)} dB</span>
        </div>
      )}
    </div>
  );
};
