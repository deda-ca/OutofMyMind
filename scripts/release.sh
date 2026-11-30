#!/usr/bin/env bash
# Cuts a release. The work is done by scripts/release/release.ts; see its header and docs/deployment.md.
#
#   scripts/release.sh             # cut the release (needs a clean tree)
#   scripts/release.sh --dry-run   # print the version and notes, change nothing
set -euo pipefail
exec node "$(dirname "${BASH_SOURCE[0]}")/release/release.ts" "$@"
