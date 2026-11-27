import acousticModemPy from '../../python/acoustic_modem.py?raw';
import transceiverPy from '../../python/transceiver.py?raw';
import mcpServerPy from '../../python/mcp_server.py?raw';
import requirementsTxt from '../../python/requirements.txt?raw';

export interface PythonSourceFile {
  id: 'acoustic_modem' | 'transceiver' | 'mcp_server' | 'requirements';
  filename: string;
  role: string;
  language: 'python' | 'text';
  content: string;
}

export const PYTHON_SOURCE_FILES: PythonSourceFile[] = [
  {
    id: 'acoustic_modem',
    filename: 'acoustic_modem.py',
    role: 'DSP & Framing Engine — 48 kHz 4-MFSK cyclic hopping, 900 Hz Morse, analytic chirp sync, Goertzel decoder, loopback simulator',
    language: 'python',
    content: acousticModemPy,
  },
  {
    id: 'transceiver',
    filename: 'transceiver.py',
    role: 'Hardware Audio I/O — non-blocking sounddevice RX ring buffer, half-duplex TX holdoff, asyncio.Queue bridge, software loopback',
    language: 'python',
    content: transceiverPy,
  },
  {
    id: 'mcp_server',
    filename: 'mcp_server.py',
    role: 'Model Context Protocol Server — FastMCP tools (send_machine_packet, broadcast_human_morse, read_acoustic_inbox) & live resource',
    language: 'python',
    content: mcpServerPy,
  },
  {
    id: 'requirements',
    filename: 'requirements.txt',
    role: 'Pinned Python dependency manifest (numpy, scipy, sounddevice, mcp, pydantic)',
    language: 'text',
    content: requirementsTxt,
  },
];

export function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function downloadAllAsSetupScript(): void {
  const heredocParts = PYTHON_SOURCE_FILES.map(
    (f) => `cat <<'EOF_${f.id.toUpperCase()}' > "${f.filename}"\n${f.content.trimEnd()}\nEOF_${f.id.toUpperCase()}`
  ).join('\n\n');

  const script = `#!/usr/bin/env bash
# Dual-Band Hybrid Acoustic Modem & MCP Prototype — Bundle Extractor
set -euo pipefail

mkdir -p dual_band_acoustic_modem
cd dual_band_acoustic_modem

${heredocParts}

echo "Extracted all 4 prototype files into ./dual_band_acoustic_modem"
echo "Next steps:"
echo "  python3 -m venv .venv && source .venv/bin/activate"
echo "  pip install -r requirements.txt"
echo "  python acoustic_modem.py"
`;
  downloadTextFile('extract_acoustic_modem.sh', script);
}
