# Allowlist Merkle Root vs. Explicit Entries

The allowlist-token contract supports two ways of expressing who may hold or transfer tokens:

1. **Merkle-root mode** — the issuer stores a single 32-byte Merkle root on-chain and users present a Merkle proof when they need to be checked.
2. **Explicit entries** — the issuer writes each allowed address into contract storage with `add_to_allowlist` and removes them with `remove_from_allowlist`.

Both modes can be used in the same deployment, but they are consulted by different entry points. This page explains the trade-offs so you can pick the right one for your issuance.

> For the mechanics of building and rotating a tree, see [Allowlist Merkle Root](./allowlist-merkle-root.md).

## Quick comparison

| Dimension | Merkle-root mode | Explicit entries |
| --- | --- | --- |
| On-chain storage | One 32-byte root (`set_allowlist_root`) | One `Allowed` entry per address |
| Cost model | Constant, independent of list size | Scales linearly with the number of addresses |
| Update workflow | Rotate the root; **all previously issued proofs become invalid** | `add_to_allowlist` / `remove_from_allowlist` per address |
| Batch limits | N/A (single root write) | `MAX_BATCH_SIZE = 45` addresses per batch call |
| Per-entry metadata | None | Optional `expiration_ledger` and provenance recorded with the entry |
| Scalability | Proofs bounded by `MAX_MERKLE_PROOF_LEN = 32` levels (~2^32 holders) | Practical up to the storage and gas budget you are willing to pay |
| Privacy | Membership is **not** revealed on-chain; only the proof is submitted | Every allowed address is publicly readable in contract storage |
| Operational complexity | Off-chain tree generation, proof distribution, and re-issuance on rotation | Direct admin calls; no off-chain infrastructure required |
| Who consults it | `is_allowed_with_proof` and `transfer_with_proof` | `is_allowed` and the standard transfer path |

## On-chain storage and cost

**Merkle-root mode** stores exactly one value: the 32-byte root written by `set_allowlist_root`. The on-chain footprint is constant whether the list has ten addresses or ten million. The cost of the write does not grow with the list, and there is no per-holder storage rent or ledger entry to maintain.

**Explicit entries** store an `Allowed` entry per address. Each `add_to_allowlist` call writes persistent state for that address, so both the storage footprint and the total cost of onboarding grow linearly with the size of the list. For small, stable lists (a handful of institutional holders, a fixed set of treasury addresses) this is usually negligible and far simpler to reason about. For large or frequently changing lists it becomes the dominant cost.

## Update workflow

**Merkle-root mode** updates by rotation: you rebuild the tree off-chain with the new membership and call `set_allowlist_root` with the new root. This is a single write, but it is a **global invalidation event** — every proof generated against the previous root stops verifying immediately. Any holder who has not yet been handed a fresh proof for the new root will fail `is_allowed_with_proof` / `transfer_with_proof` until you redistribute proofs. Plan rotations around your distribution channel (email, portal, API) and consider overlapping validity windows if you cannot push new proofs atomically.

**Explicit entries** update incrementally. `add_to_allowlist` and `remove_from_allowlist` affect exactly one address and leave every other entry untouched. There is no global invalidation and no proof redistribution. Batch onboarding is supported, but each batch call is capped at `MAX_BATCH_SIZE = 45` addresses, so large onboarding runs must be split across multiple transactions. Explicit entries can also carry an optional `expiration_ledger`, letting an entry lapse automatically without an admin call, and optional provenance metadata recording where the entry came from — neither of which is available in Merkle-root mode.

## List-size scalability

**Merkle-root mode** scales to very large lists. Proof length is bounded by `MAX_MERKLE_PROOF_LEN = 32` levels, which supports trees of roughly 2^32 leaves — far beyond any realistic holder count. Verification cost is proportional to proof length (at most 32 hashes), not to the size of the list, so a million-holder allowlist verifies as cheaply as a ten-holder one. The practical ceiling is off-chain: your tooling must be able to generate and serve proofs for the tree.

**Explicit entries** have no hard protocol ceiling, but every lookup and every write touches per-address storage, and every onboarding transaction is limited to `MAX_BATCH_SIZE = 45` addresses. Beyond a few thousand addresses, the operational and cost overhead of explicit mode usually outweighs its simplicity.

## Privacy

**Merkle-root mode** does not reveal membership on-chain. The contract stores only the root; a user submits a proof at the moment of verification, and the proof does not disclose the rest of the list. Observers can see that *some* address proved membership, but not who else is on the list. This matters for issuers who do not want their holder base to be enumerable by anyone reading the chain.

**Explicit entries** are public. Every address added with `add_to_allowlist` is readable from contract storage, so the full allowlist — and any provenance or expiration metadata attached to it — is visible to all observers. If confidentiality of the holder set is a requirement, explicit mode is not suitable on its own.

## Operational complexity

**Merkle-root mode** moves complexity off-chain. You need a pipeline that builds the tree from your source-of-truth list, computes the root, submits `set_allowlist_root`, generates a proof per holder, and distributes those proofs. You also need a re-issuance process for every rotation, since old proofs die with the old root. In exchange, on-chain operations are trivial and cheap.

**Explicit entries** need no off-chain infrastructure. An admin key calls `add_to_allowlist` / `remove_from_allowlist` directly, and the contract is the source of truth. The trade-off is transaction volume: onboarding N addresses takes at least `ceil(N / 45)` batch calls, and every change is an on-chain transaction.

## Using both modes together

The two modes can coexist in one deployment, but they are **not** interchangeable at verification time:

- `is_allowed_with_proof` and `transfer_with_proof` consult the stored Merkle root. An address that exists only as an explicit `Allowed` entry will not pass these checks unless it is also in the tree.
- `is_allowed` and the standard transfer path consult explicit entries. An address that exists only in the Merkle tree will not pass these checks unless it is also added explicitly.

A common pattern is to use explicit entries for a small set of privileged or long-lived addresses (treasury, market makers) and Merkle-root mode for a large, rotating holder base — but be deliberate about which entry point each class of user goes through.

One more operational note: `set_allowlist_root` is **blocked while the contract is paused**. If you pause the contract during an incident, root rotations must wait until it is unpaused, so plan rotations accordingly.

## Decision guide

Choose **Merkle-root mode** when:

- The allowlist is large (hundreds of addresses or more) or expected to grow.
- You want constant on-chain cost regardless of list size.
- Holder-set confidentiality matters.
- You can operate off-chain tree generation and proof distribution, and you can handle proof re-issuance on rotation.

Choose **explicit entries** when:

- The allowlist is small and changes infrequently.
- You want the contract to be the single source of truth with no off-chain tooling.
- You need per-entry `expiration_ledger` or provenance metadata.
- Incremental add/remove without global invalidation is important.
- Public visibility of the allowlist is acceptable or desirable.

Choose **both** when you have a small privileged set plus a large rotating base, and you are prepared to route each class of user through the correct verification entry point.

## See also

- [Allowlist Merkle Root](./allowlist-merkle-root.md) — tree construction, root rotation, and proof generation.
- `contracts/allowlist-token/src/lib.rs` — authoritative definitions of `set_allowlist_root`, `add_to_allowlist`, `remove_from_allowlist`, `is_allowed`, `is_allowed_with_proof`, `transfer_with_proof`, `MAX_BATCH_SIZE`, and `MAX_MERKLE_PROOF_LEN`.