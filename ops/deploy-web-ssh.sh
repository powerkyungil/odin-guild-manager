#!/usr/bin/env bash
# Forced SSH command for the hanulon-web-deploy account on hanul-on.site.
# Installed as root:root 0755 at /usr/local/bin/hanulon-web-ssh.
# Accepts only "check" and "deploy <40-hex commit SHA>" (release tar.gz on stdin).
set -euo pipefail

if [[ "${SSH_ORIGINAL_COMMAND:-}" == check ]]; then
  exec sudo -n /usr/local/sbin/hanulon-web-deploy check
fi

if [[ "${SSH_ORIGINAL_COMMAND:-}" =~ ^deploy\ ([0-9a-f]{40})$ ]]; then
  exec sudo -n /usr/local/sbin/hanulon-web-deploy "${BASH_REMATCH[1]}"
fi

echo "Only web deployment checks and release uploads are supported." >&2
exit 1
