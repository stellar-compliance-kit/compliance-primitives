# ADR-002: Compliance Officer Delegated Operational Role

## Status

Accepted

## Date

2025-01-15

## Deciders

- Protocol maintainers
- Security reviewers

## Relates to

- ADR-001 (repository ADR conventions)
- `docs/compliance-officer-delegation-threat-model.md`
- `docs/denylist-gate-authorization-model.md`

## Context

Operational compliance workflows require frequent, low-risk state changes: removing a token from an allowlist, adding or removing addresses from a denylist, and flagging jurisdictions. Today these actions must be performed by the admin/issuer key, which also holds governance authority (pausing, upgrading, transferring admin, changing signer governance, configuring audit-log destinations).

Using the admin key for routine operational changes creates two problems:

1. **Blast radius.** Every operational action requires the highest-privilege key, so a compromise of the operational workflow compromises governance.
2. **Operational friction.** Governance keys are typically held in multisig or cold storage, making frequent compliance actions slow and error-prone.

We need a limited operational delegate that can perform narrowly scoped compliance writes without being able to alter governance, pause contracts, upgrade implementations, or grant access.

## Decision

Introduce a single **compliance-officer** role, designated by the admin/issuer, with a narrowly scoped set of write entry points across three contracts:

### `allowlist-token`

- **Permissions:** `remove` only.
- The compliance officer may remove entries from the allowlist but cannot add entries, transfer admin, or change any configuration.

### `denylist-gate`

- **Permissions:** `add`, `remove`, and `batch-remove`.
- When a `SignerSet` is installed, the compliance-officer path is **bypassed**: denylist mutations must go through the signer governance flow instead. The compliance officer has no effect while a `SignerSet` is active.

### `jurisdiction-flag`

- **Permissions:** `set` and `add` codes.
- The compliance officer may set or add jurisdiction codes but cannot remove the role, change admin, or alter contract configuration.

### Delegation model

- The admin/issuer designates **at most one** compliance officer per contract.
- Designation and revocation are performed by the admin/issuer only.
- The compliance officer cannot designate or revoke itself, nor designate another compliance officer.
- The role is a delegated operational role, not a governance role.

## Rationale

- **Least privilege.** Splitting routine compliance writes from governance authority reduces the blast radius of a compromised operational key.
- **Operational velocity.** Compliance actions can be performed without unlocking multisig or cold-storage governance keys.
- **Defense in depth.** The `SignerSet` bypass on `denylist-gate` ensures that when stronger governance is configured, the delegated role cannot weaken it.
- **Simplicity.** A single delegate per contract keeps the authorization model auditable and avoids role explosion.

## Alternatives considered

- **No delegated role (status quo).** Rejected: forces governance keys into routine operational paths and increases blast radius.
- **Multiple compliance officers per contract.** Rejected: complicates revocation and audit attribution; a single delegate is sufficient for current operational needs.
- **Full denylist/allowlist write access for the delegate.** Rejected: granting allowlist `add` would let the delegate grant access, which is a governance concern.
- **Role-based access control with arbitrary roles.** Rejected: over-engineered for the current scope; a single named role is easier to reason about and audit.
- **Delegate bypassing `SignerSet` governance.** Rejected: would allow the delegate to weaken stronger governance controls.

## Limits

The compliance-officer role **cannot**:

- Set or revoke itself (designation and revocation are admin/issuer-only).
- Pause or unpause any contract.
- Upgrade any contract implementation.
- Transfer admin or issuer authority.
- Change the audit-log destination.
- Change signer governance (including installing or removing a `SignerSet`).
- Grant allowlist access (no `add` on `allowlist-token`).
- Operate on `denylist-gate` while a `SignerSet` is installed (the delegate path is bypassed).

### Trust assumptions

- The admin/issuer key is expected to be a **multisig-admin deployment**. The security of the delegated role depends on the admin key being appropriately protected.
- The compliance officer is assumed to be a trusted operational party; compromise of the delegate key is bounded by the limits above.

### Out of scope

- Multi-officer or quorum-based compliance workflows.
- Time-locked or rate-limited compliance actions.
- Off-chain compliance tooling and key management.
- Changes to the audit-log format or destination.

See `docs/compliance-officer-delegation-threat-model.md` for the threat model and `docs/denylist-gate-authorization-model.md` for the denylist authorization details, including the `SignerSet` bypass.

## Consequences

- **Positive:** Reduced blast radius for operational compliance actions; faster compliance workflows; clear, auditable authorization boundaries.
- **Positive:** `SignerSet` governance remains authoritative on `denylist-gate`.
- **Negative:** Additional role state and authorization checks in three contracts, increasing surface area slightly.
- **Negative:** Operational processes must account for the single-delegate constraint and the `SignerSet` bypass behavior.
- **Neutral:** Admin/issuer remains the root of trust; multisig-admin deployment is a deployment expectation, not enforced by the contracts.