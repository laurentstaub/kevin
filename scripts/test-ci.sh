#!/usr/bin/env bash
# Chaque suite recharge les mêmes schémas. Ne jamais les lancer en parallèle.
set -euo pipefail
: "${TEST_DATABASE_URL:?Définir TEST_DATABASE_URL vers une base de test dédiée}"
rapport=$(mktemp)
trap 'rm -f "$rapport"' EXIT
for suite in "tests/integration/*.test.js" "tests/navigateur/*.browser.js"; do
  echo "Suite $suite"
  node --test --test-reporter=tap "$suite" | tee "$rapport"
  if ! grep -Eq '^# pass [1-9][0-9]*$' "$rapport" || ! grep -qx '# skipped 0' "$rapport" || ! grep -qx '# todo 0' "$rapport"; then
    echo "Suite $suite absente, ignorée ou incomplète" >&2
    exit 1
  fi
done
