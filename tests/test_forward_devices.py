"""Exercise the packaged template without touching the host firewall."""
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1] / 'root'
INIT = (ROOT / 'etc/init.d/AdGuardHome').read_text()
FUNCTIONS = INIT[INIT.index('get_forward_devices()'):INIT.index('clear_nft_redirect()')]


class DeviceRules(unittest.TestCase):
    def rules(self, devices, port='1745'):
        with tempfile.TemporaryDirectory() as tmp:
            return subprocess.run(['sh', '-c', FUNCTIONS + """
uci() {
    [ "$*" = "-q -d   get AdGuardHome.AdGuardHome.forward_ifname" ] || return 1
    printf '%s' "$selected"
}
nft() { [ "$1" = '-f' ] && cat "$2"; }
selected="$1"
NFT_RULES_TPL="$2"
NFT_RULES_FILE=rules.nft
set_nft_redirect "$3"
""", 'sh', devices, str(ROOT / 'usr/share/AdGuardHome/adguardhome.nft.tpl'), port],
                cwd=tmp, capture_output=True, text=True)

    def test_only_selected_devices(self):
        for devices in ['br-lan', 'br-lan eth0.20 docker0']:
            result = self.rules(devices)
            self.assertEqual(result.returncode, 0, result.stderr)
            names = ', '.join(f'"{dev}"' for dev in devices.split())
            self.assertEqual([s.strip() for s in result.stdout.splitlines() if 'redirect' in s],
                [f'iifname {{ {names} }} fib daddr type local {proto} dport 53 redirect to :1745'
                 for proto in ('udp', 'tcp')])

    def test_empty_or_invalid_never_forwards(self):
        for devices in ['', 'lo', 'br-lan *', 'eth0"','a' * 16, 'br-lan lo', 'eth+']:
            result = self.rules(devices)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, '')
