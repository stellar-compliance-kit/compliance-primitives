# ADR-002: Timelocked Contract Upgrades

## Status

Accepted

## Date

2025-01-15

## Deciders

Core maintainers (see GOVERNANCE.md for the current decision-making body and quorum rules).

## Relates to

- [ADR-001: Nine Contracts vs. Monolith](./ADR-001-nine-contracts-vs-monolith.md)
- [GOVERNANCE.md](../../GOVERNANCE.md)
- [docs/upgrade-safety-checklist.md](../upgrade-safety-checklist.md)
- [STORAGE_VERSIONING.md](../../STORAGE_VERSIONING.md)
- `contracts/multisig-admin` (multisig admin contract and its `__check_auth` / upgrade path)

## Context

The protocol is deployed as a set of Soroban contracts (see ADR-001) whose logic can be
replaced through the contract upgrade mechanism. An upgrade is a privileged operation: it
swaps the executable code behind a contract address while preserving its storage and
address. That makes upgrades both powerful and dangerous — a single upgrade can change
every rule the protocol enforces, and it takes effect immediately for all users.

We must assume the following threats:

1. **Compromised admin key.** A single key that can upgrade contracts is a single point of
   failure. If that key is exfiltrated (phishing, malware, leaked CI secret, insider), an
   attacker can push arbitrary code in one transaction with no opportunity for anyone to
   react.
2. **Malicious upgrade.** Even with a healthy key, an insider or a compromised signer could
   attempt to ship code that drains funds, mints supply, or bypasses access control.
3. **Accidental upgrade.** A mistaken build, a wrong WASM hash, a misconfigured deployment
   script, or an upgrade applied to the wrong network can brick a contract or corrupt
   storage. Storage layout mistakes are especially costly because they are not always
   reversible (see STORAGE_VERSIONING.md).

An immediate, single-signature upgrade path gives users and integrators no window to
inspect pending changes, and gives the team no window to detect and cancel a bad upgrade.
Because contract storage and balances are at stake, we treat upgrade authority as the most
sensitive capability in the system.

## Decision

All contract upgrades are **timelocked** and require **M-of-N multisig approval**.

### Multisig approval

Upgrade authority is held by the multisig admin contract in `contracts/multisig-admin`,
not by a single key. The multisig enforces authorization through its `__check_auth`
implementation: an upgrade invocation is only authorized when the configured threshold
(M of N) of signers has approved it. The admin contract is the only address with upgrade
authority over the protocol contracts; no individual key can upgrade directly.

### Timelock delay

An approved upgrade does not execute immediately. Instead it is **scheduled** and becomes
executable only after a fixed timelock delay. During the delay:

- The pending upgrade (target contract, new WASM hash, and any migration notes) is visible
  on-chain and can be inspected by users, integrators, and maintainers.
- Any signer or guardian can **cancel** the pending upgrade before it executes.
- The upgrade can be **executed** only after the delay has elapsed, and only through the
  same multisig authorization path.

The delay is a protocol parameter chosen to balance safety against operational needs; it
is documented alongside the deployment configuration and reviewed as part of
GOVERNANCE.md.

### Upgrade procedure

Every upgrade follows the checklist in
[docs/upgrade-safety-checklist.md](../upgrade-safety-checklist.md), which covers:

- Reviewing storage layout changes against STORAGE_VERSIONING.md, including version bumps
  and migration steps.
- Building and verifying the WASM hash that will be scheduled.
- Scheduling through the multisig, waiting out the timelock, and executing only after the
  checklist is complete.
- Communicating the pending upgrade to users and integrators during the timelock window.

## Rationale

- **Defense in depth against key compromise.** Requiring M-of-N signatures means a single
  stolen key is not sufficient to upgrade. The timelock adds a second, independent barrier:
  even a fully compromised multisig cannot change code silently, because the change is
  visible and cancellable for the duration of the delay.
- **A reaction window.** The timelock converts an instantaneous, irreversible action into
  a predictable, observable one. Users can exit or adjust integrations, and maintainers or
  guardians can cancel a malicious or mistaken upgrade before it lands.
- **Accountability and transparency.** Scheduled upgrades are on-chain records. Anyone can
  verify what code is about to run before it runs, which is a prerequisite for the
  protocol's trust model.
- **Protection against accidents.** The delay and the checklist catch misconfigured
  deployments and storage-layout mistakes before they affect live state, complementing the
  versioning rules in STORAGE_VERSIONING.md.
- **Consistency with governance.** The multisig threshold and timelock parameters are
  governed under GOVERNANCE.md, so changing the upgrade policy itself requires the same
  level of scrutiny as an upgrade.

## Alternatives considered

1. **Single admin key with immediate upgrade.** Simplest to operate, but a single point of
   failure with no reaction window. Rejected: the blast radius of a compromised key is the
   entire protocol.
2. **Multisig without a timelock.** Removes the single-key risk but still allows an
   instant upgrade once the threshold is met. A compromised or colluding quorum, or a
   rushed approval of a bad build, would take effect immediately with no chance to cancel.
   Rejected: the timelock is cheap insurance and the main source of observability.
3. **Immutable contracts (no upgrade path).** Maximally safe against upgrade attacks, but
   makes bug fixes and migrations impossible without redeploying and migrating all state
   and integrations. Rejected: the operational and user cost is too high for a live
   protocol.
4. **Longer timelock for all upgrades.** A very long delay maximizes the reaction window
   but slows legitimate incident response. We keep a single configurable delay and rely on
   the checklist and governance process to manage urgent fixes, rather than hard-coding an
   extreme delay.

## Consequences

**Positive**

- A compromised admin key or a single malicious signer cannot unilaterally upgrade.
- Every upgrade is observable and cancellable for the timelock window.
- Storage and migration mistakes are more likely to be caught before they reach live
  state.
- Upgrade policy and parameters are transparent and governed.

**Negative / trade-offs**

- **Incident response latency.** Legitimate emergency fixes must wait out the timelock.
  This is the central trade-off: we accept slower response to bugs in exchange for
  protection against malicious or accidental upgrades. Urgent fixes are handled through
  the governance process in GOVERNANCE.md and the checklist in
  docs/upgrade-safety-checklist.md, not by bypassing the timelock.
- **Operational overhead.** Scheduling, monitoring, and executing upgrades requires
  coordination among signers and adherence to the checklist.
- **Signer management.** The security of the multisig depends on the operational hygiene
  of its signers; key rotation and signer changes are themselves governed operations.
- **User coordination.** Integrators must watch for scheduled upgrades during the timelock
  window and verify the new code before execution.