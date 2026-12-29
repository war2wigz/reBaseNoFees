#!/usr/bin/env bash
# Start a local validator that runs the real mainnet reBase router and the
# Meteora DAMM v2 program against a copy of their live accounts. Used by
# `npm run test:local` to execute signed transactions without real funds.
set -euo pipefail

SOURCE_RPC="${SOURCE_RPC:-https://api.mainnet-beta.solana.com}"
LEDGER="${LEDGER:-${TMPDIR:-/tmp}/rebase-nofees-ledger}"

exec solana-test-validator \
  --reset \
  --quiet \
  --ledger "$LEDGER" \
  --url "$SOURCE_RPC" \
  --clone-upgradeable-program 3KJ6NJxvb9oWT5xQ4XnNhnYfXVZ6QiMqztf1KV3nxfZN \
  --clone-upgradeable-program cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG \
  --clone AaDNYuBBrDnRHTnDhAWPodyp6dhyhehYeHNzAAQit9GR \
  --clone 5tConchMtiR35zP76Vbz1uv8xoG5APhwchX36Cj8base \
  --clone J4Yg7EzCHGca3wL2c6aadMXr61NeCzNTk1gCuEbW6GjV \
  --clone 4QSLGZqeMd6jPRFnEE6nwcorfkiD7sRPkU1T91BrtbKF \
  --clone BHEMR73HcjH3EF4y2nUfiaGwNJD3unMbRY8RyhZeapAd \
  --clone 9PYsM6aDPkWT7JtRGqv7DHrjsgmiYdBsfxmhZmf6egye \
  --maybe-clone HLnpSz9h2S4hiLQ43rnSD9XkcUThA7B8hQMKmDaiTLcC \
  --maybe-clone 3rmHSu74h1ZcmAisVcWerTCiRDQbUrBKmcwptYGjHfet
