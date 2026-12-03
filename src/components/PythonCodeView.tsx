import React, { useState } from 'react';
import { Check, Copy, Download, Terminal } from 'lucide-react';
import {
  downloadAllAsSetupScript,
  downloadTextFile,
  PYTHON_SOURCE_FILES,
  PythonSourceFile,
} from '../data/pythonSources';

export const PythonCodeView: React.FC = () => {
  const [activeId, setActiveId] = useState<PythonSourceFile['id']>('acoustic_modem');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const activeFile =
    PYTHON_SOURCE_FILES.find((f) => f.id === activeId) ?? PYTHON_SOURCE_FILES[0];
  const lines = activeFile.content.split('\n');

  const handleCopy = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800 pb-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">
            Production Python Tri-Band Modules
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Complete, zero-stub Python source: ultrasonic modem, &lt;20 Hz Earth-Pulse PLL,
            duty-cycled transceiver, FastMCP server, and requirements manifest.
          </p>
        </div>

        <button
          type="button"
          onClick={downloadAllAsSetupScript}
          className="flex items-center gap-2 px-4 py-2.5 text-xs font-bold bg-gradient-to-r from-cyan-500 via-teal-400 to-amber-400 hover:opacity-95 text-slate-950 rounded-xl shadow-lg shadow-cyan-500/20 transition-all whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Download All Bundle (.sh)</span>
        </button>
      </div>

      {/* Quickstart Setup Commands */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-4 shadow-lg">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold text-slate-200">
              01. Install Dependencies
            </span>
            <Terminal className="w-3.5 h-3.5 text-slate-500" />
          </div>
          <pre className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-[11px] font-mono text-cyan-300 overflow-x-auto">
{`python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt`}
          </pre>
        </div>

        <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-4 shadow-lg">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold text-slate-200">
              02. Run Loopback &amp; Earth-Pulse Sim
            </span>
            <Terminal className="w-3.5 h-3.5 text-slate-500" />
          </div>
          <pre className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-[11px] font-mono text-emerald-300 overflow-x-auto">
{`python acoustic_modem.py --earth-pulse-sim \\
  --pulse-mode schumann --snr-db 10.0`}
          </pre>
        </div>

        <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-4 shadow-lg">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold text-slate-200">
              03. Launch Off-Grid FastMCP Server
            </span>
            <Terminal className="w-3.5 h-3.5 text-slate-500" />
          </div>
          <pre className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-[11px] font-mono text-amber-300 overflow-x-auto">
{`ACOUSTIC_LOOPBACK=1 \\
ACOUSTIC_OFFGRID_DUTY_CYCLE=1 \\
python mcp_server.py`}
          </pre>
        </div>
      </div>

      {/* File Tabs & Code Viewer */}
      <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl overflow-hidden shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-slate-800 bg-slate-950/60">
          <div className="flex items-center gap-1.5 overflow-x-auto">
            {PYTHON_SOURCE_FILES.map((file) => (
              <button
                key={file.id}
                type="button"
                onClick={() => setActiveId(file.id)}
                className={`px-3 py-1.5 text-xs font-mono rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                  activeId === file.id
                    ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40 font-semibold'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
                }`}
              >
                {file.filename}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="text-xs font-mono tabular-nums text-slate-500 hidden sm:inline">
              {lines.length} lines
            </span>
            <button
              type="button"
              onClick={() => handleCopy(activeFile.id, activeFile.content)}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg transition-colors whitespace-nowrap"
            >
              {copiedId === activeFile.id ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => downloadTextFile(activeFile.filename, activeFile.content)}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Save File</span>
            </button>
          </div>
        </div>

        <div className="px-4 py-2.5 border-b border-slate-800/80 text-xs text-slate-400 bg-slate-900/80">
          {activeFile.role}
        </div>

        <div className="overflow-auto max-h-[620px] bg-slate-950 p-4">
          <table className="w-full border-collapse font-mono text-xs leading-relaxed">
            <tbody>
              {lines.map((line, i) => (
                <tr key={i} className="hover:bg-slate-900/60">
                  <td className="select-none pr-4 text-right text-slate-600 tabular-nums align-top w-10">
                    {i + 1}
                  </td>
                  <td className="whitespace-pre text-slate-200">{line || ' '}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
