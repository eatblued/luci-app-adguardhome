import subprocess
import tempfile
import unittest
from pathlib import Path

script = Path(__file__).resolve().parents[1] / 'root/usr/share/AdGuardHome/log_config.sh'

class LogConfig(unittest.TestCase):
    def test_migrate(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / 'a file.yaml'
            link = Path(d) / 'link'
            link.symlink_to(p)
            for block in ('', 'log:\n  file: ""\n  max_age: 3\n  max_size: 100\n  verbose: false\n'):
                p.write_text('querylog:\n  enabled: false\n'+block+'dns:\n  port: 1745\n')
                subprocess.run(['sh', script, link], check=True)
                t=p.read_text()
                for key in ['file: /tmp/AdGuardHome.log','verbose: true','max_size: 2','max_backups: 2','enabled: true','compress: false']:
                    self.assertEqual(t.count(key+'\n'),1)
                self.assertIn('querylog:\n  enabled: false\n',t)
                self.assertIn('dns:\n  port: 1745\n',t)
                if block: self.assertIn('max_age: 3',t)
                ino=p.stat().st_ino
                subprocess.run(['sh', script, link], check=True)
                self.assertEqual(ino,p.stat().st_ino)
                self.assertTrue(link.is_symlink())
