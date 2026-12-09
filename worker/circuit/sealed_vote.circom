pragma circom 2.1.6;

include "../node_modules/circomlib/circuits/poseidon.circom";
include "../node_modules/circomlib/circuits/comparators.circom";

// Isegoria sealed vote — Semaphore pattern, one circuit.
// Proves, without revealing identity:
//   1. membership: Poseidon(secret, weight) is a leaf of the membership
//      Merkle tree whose root is public;
//   2. weight: the calibration weight bound into that leaf (x100);
//   3. nullifier: Poseidon(secret, marketHash) — one vote per market,
//      unlinkable across markets;
//   4. side binding: voteHash ties the proof to the chosen side so a
//      relayer cannot flip YES/NO in transit.
// What it does not prove: that the voter is wise, or that the weight was
// earned honestly — weight issuance is the calibration record's job.
template SealedVote(depth) {
    signal input secret;
    signal input weight;                 // calibration weight x100, 0..1000
    signal input pathElements[depth];
    signal input pathIndices[depth];     // 0 = leaf is left child
    signal input marketHash;
    signal input sideBit;                // 1 = YES, 0 = NO

    signal output root;
    signal output nullifier;
    signal output weightOut;
    signal output marketHashOut;
    signal output sideBitOut;
    signal output voteHash;

    // weight range
    component wRange = LessEqThan(16);
    wRange.in[0] <== weight;
    wRange.in[1] <== 1000;
    wRange.out === 1;

    // side is a bit
    sideBit * (sideBit - 1) === 0;

    // leaf binds secret to its registered weight
    component leaf = Poseidon(2);
    leaf.inputs[0] <== secret;
    leaf.inputs[1] <== weight;

    // Merkle membership
    signal hashes[depth + 1];
    hashes[0] <== leaf.out;
    component level[depth];
    signal left[depth];
    signal right[depth];
    for (var i = 0; i < depth; i++) {
        pathIndices[i] * (pathIndices[i] - 1) === 0;
        left[i] <== hashes[i] + pathIndices[i] * (pathElements[i] - hashes[i]);
        right[i] <== pathElements[i] + pathIndices[i] * (hashes[i] - pathElements[i]);
        level[i] = Poseidon(2);
        level[i].inputs[0] <== left[i];
        level[i].inputs[1] <== right[i];
        hashes[i + 1] <== level[i].out;
    }
    root <== hashes[depth];

    component nul = Poseidon(2);
    nul.inputs[0] <== secret;
    nul.inputs[1] <== marketHash;
    nullifier <== nul.out;

    component vh = Poseidon(2);
    vh.inputs[0] <== nul.out;
    vh.inputs[1] <== sideBit;
    voteHash <== vh.out;

    weightOut <== weight;
    marketHashOut <== marketHash;
    sideBitOut <== sideBit;
}

component main = SealedVote(10);
