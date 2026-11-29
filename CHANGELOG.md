# Changelog

## 0.6.1 (2026-11-29)

- EURC as a fourth asset (`id: "eurc"`, up to 4 entries): Circle FiatToken v2 like USDC, EIP-3009, 6 decimals, domain version `"2"`. The domain name differs by network and comes from the kit's table: `"EUR Coin"` on Fuji (0x5E44db7996c682E92a960b65AC713a54AD815c6B). Its buyer signs with the domain from the quote's `extra.name`.

## 0.6.0 (2026-11-29)

- One price per asset (hub-direct only): `assets: [{ id: "usdc"|"jpyc"|"avax", priceAtomic }]`, 1 to 3 entries, prices as strings or bigint (a JS number is refused; 1 JPYC is 10^18 atomic units). There is no rate and no conversion between them. `asset` plus `priceAtomic` still mean one USDC entry, and `asset` may name the USDC address with `assets` on a testnet. Do not give `priceAtomic` together with `assets`.
- The quote has one `hub-direct` entry per asset, in the order given. `extra` now carries `assetId`, `method` (`eip3009` or `native-pay`) and `decimals`; `name` and `version` for `eip3009`. AVAX has `asset` `0x0000000000000000000000000000000000000000`. The gate binding is the same `hub-gate-v1` formula, with the asset's address (zero for AVAX) in it, so a payment made for one asset is refused as any other.
- JPYC: name its token `address` in its entry (the kit has no default address for it). EIP-3009 `transferWithAuthorization`, domain `"JPY Coin"` version `"1"`, 18 decimals, checked like USDC (`AuthorizationUsed` followed by `Transfer`; the order is still to be proven on Fuji with the real token).
- AVAX: the buyer calls `pay(ref, validBefore)` with the price as value on the splitter (`payTo`), with `ref` = the gate-bound nonce for `r`. The gate reads `Paid(payer, ref, amount)` emitted by `payTo` itself, with `payer == from`, `ref` and `amount >= price`. A `Paid` of another contract, payer, ref or too little proves nothing. A reverted `pay` whose ref the splitter recorded elsewhere answers `payment_in_another_transaction`.
- The header may carry `asset` (`"usdc"`, `"jpyc"`, `"avax"`); without it the payment is USDC, as for 0.5.x buyers. An asset the gate does not list is `payment_asset_unknown`. `plan: "monthly"` is USDC only; the facilitator (`exact`), `prepaid` and `monthly` stay USDC only, and a gate without USDC in `assets` refuses to start with them.
- The addresses of USDC and EURC on Fuji, and the names and versions of the assets, come from the kit; `jpyc` needs an `address`.

## 0.5.2 (2026-11-28)

- hub-direct: a payment is tried for at most 3 calls; the third uses it up whatever the answer. APIs must not put anything of value in non-2xx answers.
- hub-direct: without `plan` in the header the amount decides: exactly the monthly price buys the month, and a payment is never held to a plan its amount does not match.
- README: the lookup cap cannot tell made-up payers from real ones; name your own RPC and rate-limit in front. Keep the clock on NTP; side effects may run twice after a store failure.

## 0.5.1 (2026-11-27)

- hub-direct: the record keeps the plan, payer and transaction from the moment it is taken. Whoever finishes it, after a store failure or a crash, issues the same monthly token.
- hub-direct: until one call is answered with a 2xx, the payment pays for any call to this gate on the same plan. A call the API refused or failed does not use it up.
- hub-direct: lookups are limited per gate and per payer (20 a minute on the public RPC, 600 with `settlementRpcUrl`); when limited the answer is 503 `chain_busy` with `retry-after`. A transaction is accepted for 3 days (was 24 hours), so a busy or unreachable gate does not make an honest payment run out, and paid records are kept a little longer than that.
- hub-direct: refusals after payment are 422 without `accepts` and `payment-required`; header fields are checked strictly, so arrays and numbers are refused instead of failing.
- README: one store per `gateId`.

## 0.5.0 (2026-11-27)

- Direct payments (`hub-direct`, testnets): the buyer sends the gate-bound EIP-3009 authorization to the chain itself, with `transferWithAuthorization`, and pays the gas. It then calls the API with `hub-direct-payment: base64({v:1, network, txHash, from, nonce, r, plan?})`. The gate reads the receipt from its RPC, with no facilitator. The receipt must be successful, deep enough, in a block the chain still has at that height, and at most 24 hours old. It must hold the token's `AuthorizationUsed(from, nonce)` followed by `Transfer(from, payTo, value >= price)`. The nonce must be this gate's bound nonce for `r`. The payment is recorded under the same key as an x402 payment, so it is served once, at one gate. `plan: "monthly"` buys the monthly token.
- `direct` option, off by default. With `direct: true`, `facilitatorUrl` is optional; without one, the quote offers only `hub-direct` (and prepaid) and x402 payment headers are refused. The quote's `hub-direct` entry carries `gateBinding`, `minConfirmations`, `maxAgeSeconds` and the header name. A direct gate needs `gateId` or `resource`, and an atomic store.
- Answers: not mined, not deep enough or reorganised: 402 `payment_pending` with `retry-after`, never safe to pay again. Reverted: refused, with `payment_in_another_transaction` when the authorization was used by another transaction. Already used: 409. A failed API call keeps the payment owed for the same request.
- Paid records are now kept at least 26 hours, longer than a direct transaction is accepted, so a transaction settled through a facilitator cannot be served again as `hub-direct`.

## 0.4.1 (2026-11-26)

- Closing Worker: it remembers, in the seller's store (key `closer:<chain>:<contract>`, allowed by the admin route), the channels whose buyer asked to close and when their window ends. It closes the one whose window ends soonest, drops those whose window is over, and reads the index 20 channels a run in turn, so the budget no longer grows with the index. Channels closed on chain or past their window leave the index; their records stay. The default `MAX_SUBREQUESTS` is now 48 (the free plan allows 50) and it must be at least 46: a run reads, closes and remembers within that.
- Closing Worker: a refused or partial batch read is retried one by one where the budget allows, and logged as `batch_refused`; `index_too_large_for_budget` when a full turn through the index takes three quarters of the challenge period. After a refused batch it reads one by one in later runs too, and never passes over a channel it could not read.
- Upgrade the seller Worker too: its admin route has to allow the closer's key.
- Gate binding: where binding is required (mainnet, or `requireGateBinding: true`) a gate without `gateId` and `resource` refuses to start, since its id would come from `payTo` alone; elsewhere it warns. README: the same `gateId` means one shared store, and the binding guarantee holds only when every gate on that `payTo` requires binding.
- Monthly: a token names the gate it was bought at (`gate`) and is refused at every other one (`subscription_wrong_gate`), so a shared `subscriptionSecret` no longer doubles the quota. Tokens without it (before 0.4.1) are accepted only where binding is not required.
- Tests: `gate-binding-replay`, `gate-binding-scope` and `worker-closer-scale` run in `npm test`.

## 0.4.0 (2026-11-26)

- Payments bound to one gate: the quote carries `extra.gateBinding` (`gateId`); a payment whose nonce was derived from another gate's id is refused before anything is settled. `gateId` (default from `resource` and `payTo`), `requireGateBinding` (off by default on testnets, always on for mainnet). The buyer rule is in `src/gate-binding.mjs`.
- Gates of one seller and contract must share a store for prepaid (documented; vouchers cannot carry a gate).

## 0.3.4 (2026-11-26)

- Closing Worker: with several channels a run spent its budget on looking and closed nothing. It now takes one channel after the other, starting one further on at every run, and looks at a channel only while a close still fits; the wait for a receipt also stops at the budget. `MAX_SUBREQUESTS` must be at least 36.
- Closing Worker: errors from the RPC library are logged as a category, never with the RPC address.
- `closeChannels`: `oneByOne`, `startAt`; `shouldContinue` is told whether the next step looks or closes. `createCloseChain`: `canPoll`.
- README: what happens when the block or the store cannot be read, exactly.

## 0.3.3 (2026-11-26)

- When the block cannot be read before a settlement, nothing is settled: 503 `chain_unavailable`, `not_taken`. Before, such a payment could stay unclear after a lost answer.
- Waiting for the RPC's chain id ends at the caller's deadline.
- `examples/worker-closer/`: closes prepaid channels from a Worker on a timer. `--only-requested` with `MIN_AMOUNT` also closes channels that reached it. A run can stop early (`shouldContinue`) and leaves the rest to the next one. A seller Worker on the same Cloudflare account is reached through a service binding `SELLER_WORKER`.
- Examples: `/openapi.json` is free in the prepaid example too.
- README: one shared store per `payTo` is required; the block check does not replace it. The lookup limit counts per process or isolate.

## 0.3.2 (2026-11-25)

- The default RPC is asked for the block before every settlement, like a named one; only later blocks can prove a payment. This does not make separate stores safe (see 0.3.3).
- Options are read once when the gate is created; later changes to the object have no effect.
- Payments that fail verification reach the public RPC at most ten times a minute.
- An empty `prepaid.rpcUrl` next to `readChannel` counts as none; one that is given must be valid.

## 0.3.1 (2026-11-25)

- Monthly always has an RPC to look up an unclear payment: a public one by default on Fuji and Base Sepolia.
- Overlapping requests of one buyer with the same payment answer `payment_in_progress`.
- Worker example: chain lookups no longer go to the facilitator binding.

## 0.3.0 (2026-11-25)

Upgrade gates and `api-seller-close` together.

- A close is tracked by its transaction: a channel takes calls again only when that transaction can no longer be mined. Unfinished closes are resumed with the same nonce, with a higher fee up to `MAX_FEE_GWEI`.
- Calls running when a close starts are waited for (`DRAIN_SECONDS`); the voucher is chosen after that.
- Prepaid on Workers: `examples/worker-prepaid/`, `createStoreAdmin`, and `STORE_URL` + `STORE_SECRET` for `api-seller-close`.
- Vouchers that arrive out of order are kept for an exact close; they pay for no extra call.
- `channel_record_mixed` for a record of 0.2.0 that a later contract wrote over.
- One payment is served once, per call and monthly, and buys one token; `hub-idempotency-key` lets the buyer clear up an unclear payment. On Workers a shared store is required.
- `hub-payment-status`, `payment` and `safeToPayAgain` tell "unclear, do not pay again" (409) from "not taken". `settlementRpcUrl` lets the gate read the outcome from the chain, also through RPCs that search few blocks at a time.
- Monthly tokens are bound to path and price; `monthly` needs `resource`; `monthly.acceptPrices`.
- `minDepositAtomic` is enforced. Prepaid is refused on mainnet. A refused voucher's 402 says where the channel stands (`channel.usedAtomic`, `nextAtomic`).
- Closing: only a closed status on chain counts as closed, and marked channels are checked again. `--only-requested`, `MIN_AMOUNT`.
- The API gets no payment headers, has a time limit (`upstreamTimeoutMs`), and its body is read only up to the cap.
- The file store writes through to the disk. The RPC's chain is checked.
- `prepaid.callTimeoutMs`.

## 0.2.2 (2026-11-24)

- Monthly tokens are accepted only in the spelling they were issued in. All sellers of monthly plans should update.

## 0.2.1 (2026-11-24)

- Prepaid records are kept per chain and channel contract. Records of 0.2.0 and older stay usable and closable.
- `api-seller-close` stops new vouchers on a channel before it sends the transaction, and can be run again after an unclear result.
- Overlapping calls: the channel is closed with the voucher that fits the calls actually served. An unused part of a voucher can be used by a later call.
- A reply body that breaks off half way is a failed call: 502, not counted. Replies with status 204 and 205 work.
- `allowedNetworks` only narrows the supported networks.
- New option `prepaid.earlierContracts`. New error codes `channel_record_unknown`; `channel_closing` is also used while a close is under way.
- Fuji examples use ApiPaymentChannelV2.

## 0.2.0 (2026-11-24)

Breaking: prepaid, and monthly with a quota, need a store with `compareAndSet(key, expected, next)`, or `singleInstance: true` when exactly one process uses the store.

- Voucher and quota updates are safe across several instances that share one store.
- The memory and file stores implement `compareAndSet`. Stop all 0.1 processes before starting 0.2 on the same file.
- New Durable Object store for Cloudflare Workers (`@jkamma/api-seller-kit/durable-object`).
- Stricter voucher signature format check (already on main since 4417837).

All sellers should update.
