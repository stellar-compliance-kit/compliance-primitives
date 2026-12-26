# TTL Renewal Runbook

This runbook describes how issuers and operators should keep Soroban contract storage entries live. Soroban storage entries have a time-to-live (TTL) measured in ledgers; once an entry's TTL reaches zero it is archived and can no longer be read by the contract until it is restored. This document covers which entries need renewal, the TTL policy constants, recommended cadences, the operations to extend TTLs, monitoring, and recovery.

> **Related references**
> - Storage key layout: [`docs/STORAGE_LAYOUT.md`](./STORAGE_LAYOUT.md)
> - TTL policy constants and helpers: [`crates/ttl-policy/src/lib.rs`](../crates/ttl-policy/src/lib.rs)

---

## 1. Which storage entries require renewal

Soroban distinguishes **instance** storage from **persistent** storage. Both expire, but they are extended with different operations and have different policy horizons.

### Instance storage

Instance storage holds contract-wide state that is loaded with every contract invocation. If the instance entry expires, **every** call to the contract fails until the instance is restored. Instance storage must therefore be renewed on a strict schedule.

Keys stored in instance storage (see `docs/STORAGE_LAYOUT.md` for the authoritative list) include contract configuration and administrative state. Treat the entire instance entry as a single unit: extending instance TTL extends all instance keys together.

### Persistent storage

Persistent storage holds per-key state that is only loaded when that key is accessed. Individual persistent keys can expire independently. The following persistent keys require renewal:

| Key | Purpose | Policy horizon |
| --- | --- | --- |
| `Allowed(Address)` | Addresses permitted to operate | Standard |
| `Frozen(Address)` | Addresses temporarily frozen | Standard |
| `Denied(Address)` | Addresses on the denylist | Denylist (longer) |
| `Jurisdiction(Address)` / `Jurisdictions(Address)` | Jurisdiction assignments | Standard |
| `ValidUntil(Address)` | Per-address validity expiry | Standard |
| `PendingSignerAction` | In-flight multisig signer changes | Multisig-admin (shorter) |

Notes:

- **Denylist entries** (`Denied(Address)`) use a longer horizon because denylist state is expected to persist for long periods and an accidental expiry would silently un-denylist an address. See `DENYLIST_ENTRY_TTL_THRESHOLD` / `DENYLIST_ENTRY_TTL_EXTEND_TO` below.
- **`PendingSignerAction`** uses the shorter multisig-admin horizon. Pending signer actions are transient; they should either be completed or expire quickly. Do not extend them to the full standard horizon.
- **`ValidUntil(Address)`** is itself an expiry marker. Renewing its TTL keeps the *record* readable; it does not change the validity timestamp stored in the value. Renew the record TTL before the record itself is archived, and separately manage the validity timestamp according to your issuance policy.

---

## 2. TTL policy constants

All thresholds and targets are defined in [`crates/ttl-policy/src/lib.rs`](../crates/ttl-policy/src/lib.rs). Do not hard-code ledger counts in operational scripts; read them from the policy crate or the values exported by the contract.

| Constant | Approximate value | Meaning |
| --- | --- | --- |
| `TTL_THRESHOLD` | ~7 days | Minimum remaining TTL before a standard entry is considered "near expiry" and should be extended. |
| `TTL_EXTEND_TO` | ~90 days | Target TTL after extending a standard entry. |
| `DENYLIST_ENTRY_TTL_THRESHOLD` | ~182 days | Minimum remaining TTL before a denylist entry should be extended. |
| `DENYLIST_ENTRY_TTL_EXTEND_TO` | ~365 days | Target TTL after extending a denylist entry. |
| Multisig-admin threshold | ~1 day | Minimum remaining TTL before a `PendingSignerAction` entry should be extended or resolved. |
| Multisig-admin target | ~30 days | Target TTL after extending a multisig-admin entry. |

Ledger time is approximate: Soroban converts days to ledgers using the network's expected ledger close time. Always compute thresholds using the helpers in `crates/ttl-policy` rather than assuming a fixed ledgers-per-day value.

### Renewal rule of thumb

Extend an entry when its remaining TTL falls **below the threshold** for its class, and extend it **to the target** for that class:

- Standard entries: extend when remaining TTL < `TTL_THRESHOLD` (~7 days), to `TTL_EXTEND_TO` (~90 days).
- Denylist entries: extend when remaining TTL < `DENYLIST_ENTRY_TTL_THRESHOLD` (~182 days), to `DENYLIST_ENTRY_TTL_EXTEND_TO` (~365 days).
- Multisig-admin entries: extend or resolve when remaining TTL < ~1 day, to ~30 days.

---

## 3. Recommended renewal cadence

Because thresholds are expressed in days, a daily sweep is sufficient and leaves ample margin:

| Cadence | Action |
| --- | --- |
| **Daily** | Run the instance TTL check and extend if below `TTL_THRESHOLD`. Sweep persistent keys and extend any below their class threshold. Check `PendingSignerAction` entries; resolve or extend any below the multisig-admin threshold. |
| **Weekly** | Review monitoring dashboards and alert history. Confirm no entries are trending toward expiry without renewal. |
| **On deploy / upgrade** | Run a full sweep immediately after any contract upgrade or migration, since new keys may have been written with default TTLs. |
| **Before known quiet periods** | Run a full sweep before holidays or periods when operators will be unavailable, so no entry crosses its threshold during the gap. |

A daily sweep is cheap: it reads TTLs and only submits extension transactions for entries that actually need it. Do not extend entries that are already above their threshold — unnecessary extensions waste fees and can mask a broken sweep.

---

## 4. Operations to extend TTLs

TTL extension is performed with Soroban's `ExtendFootprintTTL` operation (or the equivalent contract-level helper exposed by this project). The operation takes a footprint of the keys to extend and a target TTL; the network extends each listed entry to at least that TTL, capped by the network maximum.

### 4.1 Extending instance storage

Instance storage is extended by including the contract instance key in the footprint:

1. Build a transaction with an `ExtendFootprintTTL` operation.
2. Set the footprint to include the contract instance entry (the contract's own address as the instance key).
3. Set the extend-to value to `TTL_EXTEND_TO` (from `crates/ttl-policy`).
4. Simulate, sign with the issuer/admin key, and submit.

Because the instance entry covers all instance keys, a single extension refreshes the whole instance.

### 4.2 Extending persistent entries

Persistent entries are extended individually (or in batches) by listing each key in the footprint:

1. Enumerate the persistent keys that need renewal (see §1). For address-keyed entries, this means iterating the addresses currently tracked by the contract.
2. For each key, read its current remaining TTL and compare against the threshold for its class:
   - `Denied(Address)` → `DENYLIST_ENTRY_TTL_THRESHOLD` / `DENYLIST_ENTRY_TTL_EXTEND_TO`
   - `PendingSignerAction` → multisig-admin threshold / target
   - All other persistent keys → `TTL_THRESHOLD` / `TTL_EXTEND_TO`
3. Build an `ExtendFootprintTTL` operation whose footprint contains only the keys that are below threshold, with the extend-to value set to the appropriate target for each class. If keys of different classes need different targets, submit separate operations per class.
4. Simulate, sign, and submit.

Batch size is bounded by transaction footprint and size limits. If the set of keys to renew is large, split it into multiple transactions; each transaction is independent and idempotent.

### 4.3 Extending multisig-admin entries

`PendingSignerAction` entries should be handled with priority:

- If the pending action is still wanted, complete it (which writes the resulting state with a fresh TTL) rather than merely extending it.
- If the action is stale, let it expire or explicitly cancel it.
- Only extend the TTL if the action must remain pending longer than the ~1 day threshold, and extend only to the ~30 day target.

### 4.4 Operational checklist per sweep

1. Read the policy constants from `crates/ttl-policy` (or the contract's exported values) to confirm thresholds have not changed.
2. Query remaining TTL for the instance entry and all tracked persistent keys.
3. Partition keys into "below threshold" buckets by class.
4. Submit extension operations per bucket.
5. Re-query TTLs to confirm the extensions landed.
6. Record the sweep result (counts extended, any failures) in the operations log.

---

## 5. Monitoring and alerting

Monitoring should catch entries **before** they reach their threshold, not after.

### Metrics to collect

- Remaining TTL (in ledgers and in approximate days) for the contract instance entry.
- Remaining TTL for each persistent key class, aggregated as the **minimum** remaining TTL per class.
- Count of keys below threshold per class.
- Count of `PendingSignerAction` entries and their minimum remaining TTL.
- Result of the most recent renewal sweep (success/failure, timestamp).

### Alert thresholds

Set alerts with enough lead time to run a manual sweep if automation fails:

| Alert | Condition | Severity |
| --- | --- | --- |
| Instance TTL warning | Instance remaining TTL < 2 × `TTL_THRESHOLD` (~14 days) | Warning |
| Instance TTL critical | Instance remaining TTL < `TTL_THRESHOLD` (~7 days) | Critical |
| Persistent key warning | Any standard key remaining TTL < 2 × `TTL_THRESHOLD` | Warning |
| Persistent key critical | Any standard key remaining TTL < `TTL_THRESHOLD` | Critical |
| Denylist warning | Any `Denied(Address)` remaining TTL < `DENYLIST_ENTRY_TTL_THRESHOLD` + 30 days | Warning |
| Denylist critical | Any `Denied(Address)` remaining TTL < `DENYLIST_ENTRY_TTL_THRESHOLD` | Critical |
| Multisig-admin warning | Any `PendingSignerAction` remaining TTL < 2 days | Warning |
| Multisig-admin critical | Any `PendingSignerAction` remaining TTL < 1 day | Critical |
| Sweep failure | Daily sweep did not complete successfully | Warning (escalate to Critical if two consecutive failures) |

Instance TTL alerts should page on-call at Critical severity, because an expired instance halts all contract activity.

---

## 6. Failure and recovery: entries that have already expired

If an entry's TTL reaches zero, it is archived. Reads of that key fail until it is restored. Recovery differs by storage type.

### 6.1 Expired instance entry

An expired instance entry blocks **all** contract calls. Recovery:

1. **Stop automated traffic** to the contract to avoid a flood of failing transactions.
2. **Restore the instance entry** using Soroban's `RestoreFootprint` operation with the contract instance key in the footprint. This un-archives the entry and gives it a fresh TTL.
3. **Immediately extend** the restored instance entry to `TTL_EXTEND_TO` using `ExtendFootprintTTL`.
4. **Verify** by issuing a read-only call to the contract and confirming it succeeds.
5. **Resume traffic** and confirm the daily sweep is running.
6. **Post-incident:** determine why the sweep did not extend the instance before expiry and fix the root cause (missed cron, failed transaction, insufficient fee, key rotation issue).

### 6.2 Expired persistent entry

An expired persistent key only affects operations that read that key. Recovery:

1. **Identify the expired key(s)** from the failing operation or monitoring.
2. **Restore** each expired key with `RestoreFootprint`, listing the key in the footprint.
3. **Extend** the restored key to the target TTL for its class (`TTL_EXTEND_TO`, `DENYLIST_ENTRY_TTL_EXTEND_TO`, or the multisig-admin target).
4. **Verify** the key is readable and its value is intact.
5. **Assess impact:**
   - An expired `Denied(Address)` means the address was treated as not-denied while archived. Review activity during the outage window and re-apply any required restrictions.
   - An expired `Allowed(Address)` means the address could not operate while archived; no security impact, but confirm no in-flight operations were dropped.
   - An expired `PendingSignerAction` means the pending change was lost. Re-create the pending action if it is still required, or confirm it is no longer needed.
   - An expired `ValidUntil(Address)` record means validity could not be checked; confirm no operations proceeded on an unverifiable address.
6. **Post-incident:** add the key class to the sweep if it was missed, and review alert coverage.

### 6.3 General recovery notes

- `RestoreFootprint` and `ExtendFootprintTTL` are separate operations; restoring does not by itself bring an entry to the full target TTL. Always follow a restore with an extend.
- Restores require the archived entry's ledger data to still be available on the network. Restore promptly; do not leave entries archived for extended periods.
- All recovery operations must be signed by the issuer/admin key authorized for the contract. Follow your key-management procedure.
- After any recovery, run a full sweep across all key classes to catch any other entries that are close to expiry.

---

## 7. Quick reference

| Item | Value / action |
| --- | --- |
| Standard threshold | `TTL_THRESHOLD` (~7 days) |
| Standard target | `TTL_EXTEND_TO` (~90 days) |
| Denylist threshold | `DENYLIST_ENTRY_TTL_THRESHOLD` (~182 days) |
| Denylist target | `DENYLIST_ENTRY_TTL_EXTEND_TO` (~365 days) |
| Multisig-admin threshold | ~1 day |
| Multisig-admin target | ~30 days |
| Sweep cadence | Daily (plus on deploy and before quiet periods) |
| Extend operation | `ExtendFootprintTTL` with the relevant keys in the footprint |
| Restore operation | `RestoreFootprint`, followed by `ExtendFootprintTTL` |
| Constants source | `crates/ttl-policy/src/lib.rs` |
| Key layout source | `docs/STORAGE_LAYOUT.md` |