#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

scripts/build_fskit_runtime_probe_bundle.sh

bundle_path="${SUPADRIVE_FSKIT_BUILD_DIR:-$ROOT/.build/fskit-runtime-probe}/SupadriveFSKitRuntimeProbe.appex"

codesign --force --sign - "$bundle_path"
codesign --verify --strict --verbose=2 "$bundle_path"

echo "bundlePath=$bundle_path"
codesign -dv "$bundle_path" 2>&1
echo "developerIDOrAppStoreSigningStillRequired=yes"
echo "runtimeInstallMountProofStillRequired=yes"
echo "gate=pass"
echo "FSKit runtime probe ad-hoc signing passed"
