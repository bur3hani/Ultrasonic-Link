import acousticModemPy from '../../python/acoustic_modem.py?raw';
import earthPulseSyncPy from '../../python/earth_pulse_sync.py?raw';
import transceiverPy from '../../python/transceiver.py?raw';
import mcpServerPy from '../../python/mcp_server.py?raw';
import requirementsTxt from '../../python/requirements.txt?raw';

export interface PythonSourceFile {
  id: 'acoustic_modem' | 'earth_pulse_sync' | 'transceiver' | 'mcp_server' | 'requirements';
  filename: string;
  role: string;
  language: 'python' | 'text';
  content: string;
}

export const PYTHON_SOURCE_FILES: PythonSourceFile[] = [
  {
    id: 'acoustic_modem',
    filename: 'acoustic_modem.py',
    role: 'DSP & Framing Engine — 48 kHz 4-MFSK cyclic hopping, 900 Hz Morse, Mode 00 SYNC_BEACON handoff, analytic chirp sync, Goertzel decoder, --earth-pulse-sim CLI',
    language: 'python',
    content: acousticModemPy,
  },
  {
    id: 'earth_pulse_sync',
    filename: 'earth_pulse_sync.py',
    role: 'Infrasound & Earth-Pulse Sync (<20 Hz) — 0.20 Hz microbarom & 7.83 Hz Schumann quadrature PLL, 12–16 Hz wake beacon detector, Simulation & UDP/Serial/I2C bridges',
    language: 'python',
    content: earthPulseSyncPy,
  },
  {
    id: 'transceiver',
    filename: 'transceiver.py',
    role: 'Hardware Audio I/O — non-blocking sounddevice RX ring buffer, half-duplex TX holdoff, Earth-pulse duty-cycled sleep/wake supervision, asyncio.Queue bridge',
    language: 'python',
    content: transceiverPy,
  },
  {
    id: 'mcp_server',
    filename: 'mcp_server.py',
    role: 'Model Context Protocol Server — FastMCP tools (send_machine_packet, broadcast_human_morse, read_acoustic_inbox, get_earth_pulse_sync_status, set_offgrid_duty_cycle)',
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
# Ultrasonic Link (Tri-Band Hybrid Off-Grid Acoustic Modem & MCP) — Bundle Extractor
# Engineered by Buruops Intelligence Labs (buruops.com)
set -euo pipefail

mkdir -p ultrasonic_link
cd ultrasonic_link

${heredocParts}

echo "Extracted all ${PYTHON_SOURCE_FILES.length} prototype files into ./ultrasonic_link"
echo "Next steps:"
echo "  python3 -m venv .venv && source .venv/bin/activate"
echo "  pip install -r requirements.txt"
echo "  python acoustic_modem.py --earth-pulse-sim"
`;
  downloadTextFile('extract_ultrasonic_link.sh', script);
}
