#!/usr/bin/env bash
set -euo pipefail
exec bash "$CI_SOURCE/scripts/ci/guest-test.sh" extended
