#!/usr/bin/env bash
# DEV-ONLY trusted setup for local proving/verification tests.
# Production must use a real multi-party Powers of Tau ceremony output;
# a single-contributor setup like this one must never secure real votes.
set -euo pipefail
cd "$(dirname "$0")"
SNARKJS=../node_modules/.bin/snarkjs
if [ ! -f pot13_final.ptau ]; then
  $SNARKJS powersoftau new bn128 13 pot13_0000.ptau -v
  $SNARKJS powersoftau contribute pot13_0000.ptau pot13_0001.ptau --name="isegoria-dev" -v -e="dev entropy $(date +%s)"
  $SNARKJS powersoftau prepare phase2 pot13_0001.ptau pot13_final.ptau -v
fi
$SNARKJS groth16 setup sealed_vote.r1cs pot13_final.ptau sealed_vote_0000.zkey
$SNARKJS zkey contribute sealed_vote_0000.zkey sealed_vote_final.zkey --name="isegoria-dev" -v -e="dev entropy $(date +%s)"
$SNARKJS zkey export verificationkey sealed_vote_final.zkey verification_key.json
echo "dev setup done: sealed_vote_final.zkey + verification_key.json"
