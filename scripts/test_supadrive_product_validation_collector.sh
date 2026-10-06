#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$ROOT/scripts/collect_supadrive_product_validation.sh"

bash -n "$SCRIPT"

help_output="$("$SCRIPT" --help)"
grep -Fq "Collect product-validation evidence" <<<"$help_output" || {
  printf 'error: help output missing collector description\n' >&2
  exit 1
}
grep -Fq -- "--start-if-needed" <<<"$help_output" || {
  printf 'error: help output missing start-if-needed option\n' >&2
  exit 1
}
grep -Fq "Start the bundled Supadrive folder component directly" <<<"$help_output" || {
  printf 'error: help output should describe the Supadrive folder component, not a service\n' >&2
  exit 1
}
grep -Fq -- "--allow-missing-backend-logs" <<<"$help_output" || {
  printf 'error: help output missing backend log override option\n' >&2
  exit 1
}
grep -Fq "usage: scripts/collect_supadrive_product_validation.sh" <<<"$help_output" || {
  printf 'error: help output should use the product validation script name\n' >&2
  exit 1
}
grep -Fq "SUPADRIVE_VALIDATION_ROLE" <<<"$help_output" || {
  printf 'error: help output missing validation env aliases\n' >&2
  exit 1
}
if grep -Fq "SUPADRIVE_PROOF_" "$SCRIPT"; then
  printf 'error: product validation collector still accepts proof-named environment aliases\n' >&2
  exit 1
fi
if [[ -e "$ROOT/scripts/collect_supadrive_product_proof.sh" ]]; then
  printf 'error: proof-named product validation wrapper still exists\n' >&2
  exit 1
fi
grep -Fq "searchContentFetches=0" "$SCRIPT" || {
  printf 'error: collector must record metadata-search zero content fetches\n' >&2
  exit 1
}
grep -Fq "blocks=0" "$SCRIPT" || {
  printf 'error: collector must check stat visible allocation\n' >&2
  exit 1
}
grep -Fq "rangeResponseCount" "$SCRIPT" || {
  printf 'error: collector must summarize backend range responses\n' >&2
  exit 1
}
grep -Fq "backend range log is missing" "$SCRIPT" || {
  printf 'error: collector must fail when backend range logs are missing\n' >&2
  exit 1
}
grep -Fq "visibleAllocationVerdict=" "$SCRIPT" || {
  printf 'error: collector must emit visible allocation verdict\n' >&2
  exit 1
}
grep -Fq "sparseReadVerdict=" "$SCRIPT" || {
  printf 'error: collector must emit sparse read verdict\n' >&2
  exit 1
}
grep -Fq "fullObjectFetchVerdict=" "$SCRIPT" || {
  printf 'error: collector must emit full object fetch verdict\n' >&2
  exit 1
}
if grep -Fq 'AWS_SECRET_ACCESS_KEY" >' "$SCRIPT"; then
  printf 'error: collector appears to write secret environment directly to a report\n' >&2
  exit 1
fi
if grep -Fq '$HOME/Supadrive' "$SCRIPT"; then
  printf 'error: collector still falls back to ~/Supadrive instead of product /Volumes/<filespace>\n' >&2
  exit 1
fi
if grep -Fq 'RuntimeConfig.local.json' "$SCRIPT"; then
  printf 'error: collector still accepts legacy RuntimeConfig.local.json\n' >&2
  exit 1
fi
if grep -Fq "filesystem-service-start" "$SCRIPT" ||
   grep -Fq "filesystem-service-status" "$SCRIPT" ||
   grep -Fq "filesystem-service-app.entitlements" "$SCRIPT" ||
   grep -Fq "filesystem-service-binary.entitlements" "$SCRIPT"; then
  printf 'error: collector still writes service-named report files\n' >&2
  exit 1
fi
if grep -Fq "filesystem service" "$SCRIPT"; then
  printf 'error: collector still uses service wording\n' >&2
  exit 1
fi

printf 'supadriveProductValidationCollector=ready\n'
