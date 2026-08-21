#!/usr/bin/env bash
# Chain truth for the live audit.
#
# Everything the app claims about a position has to agree with what the
# deployed clearing house says at the same block. This reads the contract
# directly with cast and emits one JSON document, so the comparison is
# integer-to-integer rather than screenshot-to-impression.
#
# Usage: scripts/verify/chain-truth.sh [output.json]
set -euo pipefail

RPC="${RPC:-https://testrpc.xlayer.tech/terigon}"
# Addresses are DERIVED from the committed deployment manifest, never copied.
# A probe holding its own address copy keeps reading the superseded deployment
# after a migration and reports its answers as current.
MANIFEST="$(dirname "$0")/../../lib/protocol/deployments/1952.json"
read -r CH VAULT ANCHOR COLLATERAL <<<"$(node -e '
const r = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
process.stdout.write([
  r.contracts.clearingHouse.address,
  r.contracts.vault.address,
  r.contracts.oracleAnchor.address,
  r.collateral.address,
].join(" "));
' "$MANIFEST")"
[ -n "$CH" ] && [ -n "$VAULT" ] && [ -n "$ANCHOR" ] && [ -n "$COLLATERAL" ] || {
  echo "could not derive addresses from $MANIFEST" >&2; exit 1; }
OUT="${1:-/dev/stdout}"

POS_SIG='getPosition(uint256)((address,uint8,bool,uint64,bytes32,uint256,uint256,uint256,uint256,int256))'

call() { cast call "$@" --rpc-url "$RPC" 2>&1 | head -1; }

block=$(cast block-number --rpc-url "$RPC")
next=$(call "$CH" 'nextPositionId()(uint256)' | awk '{print $1}')

echo "{" > "$OUT"
echo "  \"readAt\": \"$(date -u +%Y-%m-%dT%H:%M:%SZ)\"," >> "$OUT"
echo "  \"block\": $block," >> "$OUT"
echo "  \"chainId\": 1952," >> "$OUT"
echo "  \"nextPositionId\": $next," >> "$OUT"

# --- vault -----------------------------------------------------------------
nav=$(call "$VAULT" 'totalAssets()(uint256)' | awk '{print $1}')
shares=$(call "$VAULT" 'totalSupply()(uint256)' | awk '{print $1}')
vaultCash=$(call "$COLLATERAL" 'balanceOf(address)(uint256)' "$VAULT" | awk '{print $1}')
chCash=$(call "$COLLATERAL" 'balanceOf(address)(uint256)' "$CH" | awk '{print $1}')
echo "  \"vault\": { \"navE6\": $nav, \"shares\": $shares, \"cashE6\": $vaultCash }," >> "$OUT"
echo "  \"clearingHouseCashE6\": $chCash," >> "$OUT"

# --- positions -------------------------------------------------------------
echo "  \"positions\": [" >> "$OUT"
first=1
for ((i=1; i<next; i++)); do
  raw=$(call "$CH" "$POS_SIG" "$i")
  # cast prints the tuple as (a, b, c, ...); strip parens and split on commas.
  clean=$(echo "$raw" | tr -d '()' | sed 's/\[[^]]*\]//g')
  IFS=',' read -r owner status isLong openedAt symbolKey sizeE6 collateralE6 entryE8 unitsE6 entryFunding <<< "$clean"
  trim() { echo "$1" | xargs; }
  status=$(trim "$status")
  equity=""; maint=""; liq=""; funding=""
  if [ "$status" = "1" ]; then
    equity=$(call "$CH" 'equityE6(uint256)(int256)' "$i" | awk '{print $1}')
    maint=$(call "$CH" 'maintenanceMarginE6(uint256)(uint256)' "$i" | awk '{print $1}')
    liq=$(call "$CH" 'liquidationPriceE8(uint256)(uint256)' "$i" | awk '{print $1}')
    funding=$(call "$CH" 'fundingOwedE6(uint256)(int256)' "$i" | awk '{print $1}')
  fi
  [ $first -eq 1 ] || echo "    ," >> "$OUT"
  first=0
  cat >> "$OUT" <<ENTRY
    {
      "id": $i,
      "owner": "$(trim "$owner")",
      "status": $status,
      "isLong": $(trim "$isLong"),
      "openedAt": $(trim "$openedAt"),
      "symbolKey": "$(trim "$symbolKey")",
      "sizeE6": $(trim "$sizeE6"),
      "collateralE6": $(trim "$collateralE6"),
      "entryPriceE8": $(trim "$entryE8"),
      "unitsE6": $(trim "$unitsE6"),
      "equityE6": ${equity:-null},
      "maintenanceMarginE6": ${maint:-null},
      "liquidationPriceE8": ${liq:-null},
      "fundingOwedE6": ${funding:-null}
    }
ENTRY
done
echo "  ]," >> "$OUT"

# --- anchored marks --------------------------------------------------------
echo "  \"anchor\": [" >> "$OUT"
first=1
for sym in AAPL NVDA TSLA MSFT GOOGL AMZN META SPY QQQ; do
  key=$(cast keccak "$sym")
  out=$(call "$ANCHOR" 'latestPrice(bytes32)(uint256,uint64)' "$key" || true)
  price=$(echo "$out" | awk '{print $1}')
  case "$price" in ''|*Error*|*error*) continue;; esac
  ts=$(cast call "$ANCHOR" 'latestPrice(bytes32)(uint256,uint64)' "$key" --rpc-url "$RPC" 2>/dev/null | tail -1 | awk '{print $1}')
  [ $first -eq 1 ] || echo "    ," >> "$OUT"
  first=0
  echo "    { \"symbol\": \"$sym\", \"key\": \"$key\", \"priceE8\": $price, \"anchoredAt\": ${ts:-0} }" >> "$OUT"
done
echo "  ]" >> "$OUT"
echo "}" >> "$OUT"
