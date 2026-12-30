"""Run in the clean desktop export before pushing any public history."""
import re
import subprocess
import sys
from pathlib import Path
if not Path('src/core/service.ts').is_file():
    sys.exit('Run from the root of the desktop export')
def git(*args):
    return subprocess.check_output(['git', *args],text=True).splitlines()
if git('status','--porcelain'):
    sys.exit('Check a committed, clean export')
blocked = re.compile(r'(?i)(?:^|/)(?:\.env[^/]*|key\.properties|credentials\.json|client_secret[^/]*|[^/]*\.(?:p12|pfx|p8|cer|der|crt|pem|csr|certsigningrequest|key|keystore|jks|mobileprovision|provisionprofile|keychain[^/]*|token|db|sqlite[^/]*|log|aab|ipa|apk|zip|tar\.gz))$')
for ref in git('rev-list','--all'):
    paths=git('ls-tree','-r','--name-only',ref)
    if any(blocked.search(path) for path in paths):
        sys.exit('Excluded path found at '+ref)
    if subprocess.run(['git','grep','-qE','-e','^-----BEGIN (CERTIFICATE|.*PRIVATE KEY)-----',ref]).returncode != 1:
        sys.exit('Review certificate or key content at '+ref)
subprocess.run(['gitleaks','git','--redact','--no-banner','.'],check=True)
