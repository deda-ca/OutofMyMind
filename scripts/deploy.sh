#!/usr/bin/env bash
# Deploys the server and the built client to a target in scripts/deploy.jsonc. The work is done by scripts/deploy/deploy.ts;
# see its header and docs/deployment.md.
#
#   scripts/deploy.sh --list              # the targets
#   scripts/deploy.sh <target> [vX.Y.Z] [--dirty] [--skip-tests]
set -euo pipefail
exec node "$(dirname "${BASH_SOURCE[0]}")/deploy/deploy.ts" "$@"
