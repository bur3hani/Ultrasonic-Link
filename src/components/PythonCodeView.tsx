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
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100">
            Production Python Prototype Modules
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Complete, runnable Python source with zero stubs: DSP modem, hardware sounddevice
            transceiver, FastMCP server, and requirements manifest.
          </p>
        </div>

        <button
          type="button"
          onClick={downloadAllAsSetupScript}
          className="flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 text-slate-950 rounded transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Download All Bundle (.sh)</span>
        </button>
      </div>

      {/* Quickstart Setup Commands */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="bg-[#0F141E] border border-slate-800 rounded-md p-4">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-200">
              01. Install Dependencies
            </span>
            <Terminal className="w-3.5 h-3.5 text-slate-500" />
          </div>
          <pre className="bg-[#07090E] border border-slate-800 rounded p-2.5 text-[11px] font-mono text-cyan-300 overflow-x-auto">
{`python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt`}
          </pre>
        </div>

        <div className="bg-[#0F141E] border border-slate-800 rounded-md p-4">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-200">
              02. Run Echo &amp; Noise Loopback
            </span>
            <Terminal className="w-3.5 h-3.5 text-slate-500" />
          </div>
          <pre className="bg-[#07090E] border border-slate-800 rounded p-2.5 text-[11px] font-mono text-emerald-300 overflow-x-auto">
{`python acoustic_modem.py \\
  --echo-ms 12.5 --echo-gain 0.42 \\
  --snr-db 10.0`}
          </pre>
        </div>

        <div className="bg-[#0F141E] border border-slate-800 rounded-md p-4">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-200">
              03. Launch FastMCP Server
            </span>
            <Terminal className="w-3.5 h-3.5 text-slate-500" />
          </div>
          <pre className="bg-[#07090E] border border-slate-800 rounded p-2.5 text-[11px] font-mono text-amber-300 overflow-x-auto">
{`# Hardware mic/speaker mode:
ACOUSTIC_NODE_ID=1 python mcp_server.py
# Or single-PC loopback mode:
ACOUSTIC_LOOPBACK=1 python mcp_server.py`}
          </pre>
        </div>
      </div>

      {/* File Tabs & Code Viewer */}
      <div className="bg-[#0F141E] border border-slate-800 rounded-md overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-800 bg-[#0B0F17]">
          <div className="flex items-center gap-1 overflow-x-auto">
            {PYTHON_SOURCE_FILES.map((file) => (
              <button
                key={file.id}
                type="button"
                onClick={() => setActiveId(file.id)}
                className={`px-3 py-1.5 text-xs font-mono rounded whitespace-nowrap shrink-0 transition-colors ${
                  activeId === file.id
                    ? 'bg-slate-800 text-cyan-300 font-medium'
                    : 'text-slate-400 hover:text-slate-200'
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
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 rounded transition-colors whitespace-nowrap"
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
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 rounded transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Save File</span>
            </button>
          </div>
        </div>

        <div className="px-4 py-2 border-b border-slate-800/80 text-xs text-slate-400 bg-[#0F141E]">
          {activeFile.role}
        </div>

        <div className="overflow-auto max-h-[620px] bg-[#07090E] p-4">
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
