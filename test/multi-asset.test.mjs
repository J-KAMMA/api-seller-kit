// 0.6.0: hub-direct in USDC, JPYC (EIP-3009, "JPY Coin" "1", 18 decimals) and native AVAX (pay(ref, validBefore) on the splitter), one price per asset.
import assert from "node:assert/strict";
import { test } from "node:test";
import { toHex } from "viem";
import { createX402Gate } from "../src/index.mjs";
import { boundNonce, gateIdOf, keccak256 } from "../src/gate-binding.mjs";
import { createMemoryStore } from "../src/store.mjs";
import { A } from "./fixtures/gates.mjs";

const USDC = "0x5425890298aed601595a70ab815c96711a31bc65";
const JPYC = "0x4a1c5a0d3b2e9f8e7d6c5b4a39281706f5e4d3c2"; // a test token: the kit has no default JPYC address
const EURC = "0x5e44db7996c682e92a960b65ac713a54ad815c6b"; // Fuji
const NATIVE = "0x0000000000000000000000000000000000000000";
const PAY_TO = A("2").toLowerCase();
const FROM = A("4").toLowerCase();
const AUTHORIZATION_USED = "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const PAID = "0xadd42d10d9b529219d70ea941ce6ebf3380c3d7bbe8839d61f516670b40c9e3b";
const REF_USED = "0x57f451f0";
const word = (a) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
const hex = (n) => `0x${BigInt(n).toString(16)}`;
const random32 = () => toHex(crypto.getRandomValues(new Uint8Array(32)));
const nowS = () => Math.floor(Date.now() / 1000);
const PRICES = { usdc: "10000", jpyc: "1500000000000000000000", avax: "2000000000000000", eurc: "5000000" }; // 1500 JPYC does not fit a JS safe integer

function chainOf() {
  const c = { chainId: 43113, head: 100n, txs: new Map(), blocks: new Map(), used: new Set(), refs: new Set(), facilitator: 0 };
  c.block = (n) => c.blocks.get(n) ?? { number: hex(n), hash: `0x${n.toString(16).padStart(64, "b")}`, timestamp: hex(nowS() - 10) };
  const put = (logs, { at = 99n, status = "0x1" }) => {
    const hash = random32();
    c.txs.set(hash, { transactionHash: hash, status, blockNumber: hex(at), blockHash: c.block(at).hash, logs: logs.map((l, i) => ({ ...l, logIndex: hex(i) })) });
    return hash;
  };
  /** An EIP-3009 payment of `token`; `order` "swapped" puts the Transfer before AuthorizationUsed, "gap" puts a foreign log between them. */
  c.erc20 = ({ nonce, amount = 10000n, from = FROM, to = PAY_TO, token = USDC, order = "ok", ...rest }) => {
    const used = { address: token, topics: [AUTHORIZATION_USED, word(from), nonce], data: "0x" };
    const transfer = { address: token, topics: [TRANSFER, word(from), word(to)], data: hex(amount) };
    const noise = { address: A("7"), topics: [TRANSFER], data: "0x" };
    const logs = order === "swapped" ? [transfer, used] : order === "gap" ? [used, noise, transfer] : [used, transfer];
    if ((rest.status ?? "0x1") === "0x1") c.used.add(`${from}|${nonce}`);
    return put(logs, rest);
  };
  /** A native pay(ref, validBefore) on `splitter`, which emits Paid(payer, ref, amount). */
  c.native = ({ ref, amount = 2000000000000000n, payer = FROM, splitter = PAY_TO, ...rest }) => {
    if ((rest.status ?? "0x1") === "0x1") c.refs.add(`${payer}|${ref}`);
    return put([{ address: splitter, topics: [PAID, word(payer), ref], data: `0x${BigInt(amount).toString(16).padStart(64, "0")}` }], rest);
  };
  c.fetch = async (url, init) => {
    if (!url.startsWith("https://rpc.example")) {
      c.facilitator++;
      throw new Error("no facilitator on this path");
    }
    const { method, params } = JSON.parse(init.body);
    const result = (() => {
      switch (method) {
        case "eth_chainId": return hex(c.chainId);
        case "eth_blockNumber": return hex(c.head);
        case "eth_getTransactionReceipt": return c.txs.get(params[0]) ?? null;
        case "eth_getBlockByNumber": return c.block(BigInt(params[0]));
        case "eth_call": {
          const d = params[0].data;
          const from = `0x${d.slice(10 + 24, 10 + 64)}`;
          const arg = `0x${d.slice(10 + 64)}`;
          return word(d.startsWith(REF_USED) ? (c.refs.has(`${from}|${arg}`) ? "0x1" : "0x0") : c.used.has(`${from}|${arg}`) ? "0x1" : "0x0");
        }
        default: throw new Error(method);
      }
    })();
    return Response.json({ jsonrpc: "2.0", id: 1, result });
  };
  return c;
}

const base = (chain, extra = {}) => ({ network: "eip155:43113", payTo: PAY_TO, seller: A("3"), direct: true, gateId: "api-multi", resource: "https://api.example/echo", settlementRpcUrl: "https://rpc.example", store: createMemoryStore(), fetch: chain.fetch, ...extra });
const gateOf = (chain, ids = ["usdc", "jpyc", "avax"], extra = {}) => createX402Gate(base(chain, { assets: ids.map((id) => ({ id, priceAtomic: PRICES[id], ...(id === "jpyc" ? { address: JPYC } : {}) })), ...extra }));
const quoteOf = async (gate) => (await (await gate(new Request("https://api.example/echo"), null)).json()).accepts;
const headerOf = (fields) => Buffer.from(JSON.stringify({ v: 1, network: "eip155:43113", from: FROM, ...fields })).toString("base64");
let served = 0;
const api = async () => (served++, Response.json({ echo: 1 }));
const call = (gate, header) => gate(new Request("https://api.example/echo", { headers: { "hub-direct-payment": header } }), api);
const told = async (res) => {
  const b = await res.clone().json().catch(() => ({}));
  assert.notEqual(b.safeToPayAgain, true, "never told to pay again: the money may have moved");
  return [res.status, b.error];
};
const addressOf = { usdc: USDC, jpyc: JPYC, eurc: EURC, avax: NATIVE };
const nonceFor = (id, r, gateId = gateIdOf({ gateId: "api-multi" }), payTo = PAY_TO) => boundNonce({ chainId: 43113, asset: addressOf[id], payTo, gateId, r });

/** A bound payment in asset `id`, mined; the header names the asset. */
function pay(chain, id, opts = {}, header = {}) {
  const r = random32();
  const nonce = nonceFor(id, r);
  const txHash = id === "avax" ? chain.native({ ref: nonce, ...opts }) : chain.erc20({ nonce, amount: BigInt(PRICES[id]), token: addressOf[id], ...opts });
  return { r, nonce, txHash, header: headerOf({ txHash, nonce, r, asset: id, ...header }) };
}

test("the constants of the native proof are the hashes of the splitter's signatures", () => {
  const k = (s) => keccak256(new TextEncoder().encode(s));
  assert.equal(k("Paid(address,bytes32,uint256)"), PAID);
  assert.equal(k("refUsed(address,bytes32)").slice(0, 10), REF_USED);
});

test("the quote lists one hub-direct entry per asset, each with its method, decimals and domain; prices stay exact strings", async () => {
  const chain = chainOf();
  const accepts = await quoteOf(gateOf(chain));
  assert.deepEqual(accepts.map((a) => [a.scheme, a.extra.assetId, a.asset, a.amount, a.extra.method, a.extra.decimals, a.extra.name ?? null, a.extra.version ?? null, a.payTo]), [
    ["hub-direct", "usdc", USDC, "10000", "eip3009", 6, "USD Coin", "2", PAY_TO],
    ["hub-direct", "jpyc", JPYC, "1500000000000000000000", "eip3009", 18, "JPY Coin", "1", PAY_TO],
    ["hub-direct", "avax", NATIVE, "2000000000000000", "native-pay", 18, null, null, PAY_TO],
  ]);
  for (const a of accepts) assert.deepEqual(a.extra.gateBinding, { v: 1, gateId: gateIdOf({ gateId: "api-multi" }), required: true });
  // a gate that sells only AVAX and JPYC offers no USDC, and no facilitator entry
  assert.deepEqual((await quoteOf(gateOf(chain, ["avax", "jpyc"]))).map((a) => a.extra.assetId), ["avax", "jpyc"]);
  // the 0.5.x shape is one USDC entry, as before
  const legacy = await quoteOf(createX402Gate(base(chain, { asset: USDC, priceAtomic: "10000" })));
  assert.deepEqual(legacy.map((a) => [a.asset, a.amount, a.extra.name, a.extra.version, a.extra.method]), [[USDC, "10000", "USD Coin", "2", "eip3009"]]);
});

test("a JPYC payment is served once; a second header, and the same payment for another asset, are not", async () => {
  const chain = chainOf();
  const gate = gateOf(chain);
  const p = pay(chain, "jpyc");
  assert.deepEqual(await told(await call(gate, p.header)), [200, undefined]);
  assert.deepEqual(await told(await call(gate, p.header)), [409, "already_served"]);
  // the same transaction named as USDC or as AVAX: the nonce was bound to JPYC
  assert.deepEqual(await told(await call(gate, headerOf({ txHash: p.txHash, nonce: p.nonce, r: p.r, asset: "usdc" }))), [422, "payment_for_another_gate"]);
  assert.deepEqual(await told(await call(gate, headerOf({ txHash: p.txHash, nonce: p.nonce, r: p.r }))), [422, "payment_for_another_gate"]); // a 0.5.x header: USDC
  assert.deepEqual(await told(await call(gate, headerOf({ txHash: p.txHash, nonce: p.nonce, r: p.r, asset: "avax" }))), [422, "payment_for_another_gate"]);
  assert.equal(chain.facilitator, 0);
});

test("a JPYC payment is refused for the wrong amount, payTo, token or event order", async () => {
  const chain = chainOf();
  const gate = gateOf(chain);
  const cases = [
    ["amount one below the price", { amount: BigInt(PRICES.jpyc) - 1n }, "payment_not_in_transaction"],
    ["payTo is somebody else", { to: A("9") }, "payment_not_in_transaction"],
    ["another token", { token: A("8") }, "payment_not_in_transaction"],
    ["Transfer before AuthorizationUsed", { order: "swapped" }, "payment_not_in_transaction"],
    ["a log between AuthorizationUsed and Transfer", { order: "gap" }, "payment_not_in_transaction"],
    ["from is not the payer named", { from: A("5").toLowerCase() }, "payment_not_in_transaction"],
  ];
  for (const [why, opts, error] of cases) {
    const p = pay(chain, "jpyc", opts);
    assert.deepEqual(await told(await call(gate, p.header)), [422, error], why);
  }
  const before = served;
  const reverted = pay(chain, "jpyc", { status: "0x0" });
  assert.deepEqual(await told(await call(gate, reverted.header)), [422, "payment_reverted"]);
  assert.equal(served, before); // nothing was served for any refusal above
});

test("a JPYC amount of 15,000 JPYC and more survives exactly (no floats anywhere)", async () => {
  const chain = chainOf();
  const big = "15000000000000000000001";
  const gate = createX402Gate(base(chain, { assets: [{ id: "jpyc", priceAtomic: BigInt(big), address: JPYC }] }));
  assert.equal((await quoteOf(gate))[0].amount, big);
  assert.deepEqual(await told(await call(gate, pay(chain, "jpyc", { amount: BigInt(big) - 1n }).header)), [422, "payment_not_in_transaction"]);
});

test("a native AVAX payment is served once; the second header and a copied one are not", async () => {
  const chain = chainOf();
  const gate = gateOf(chain);
  const p = pay(chain, "avax");
  assert.deepEqual(await told(await call(gate, p.header)), [200, undefined]);
  assert.deepEqual(await told(await call(gate, p.header)), [409, "already_served"]);
  // replayed with another r (somebody who saw the ref on chain): not this gate's payment
  assert.deepEqual(await told(await call(gate, headerOf({ txHash: p.txHash, nonce: p.nonce, r: random32(), asset: "avax" }))), [422, "payment_for_another_gate"]);
  assert.equal(chain.facilitator, 0);
});

test("a native payment is refused: Paid from another contract, another payer, below the price, a USDC ref, reverted, too old", async () => {
  const chain = chainOf();
  const gate = gateOf(chain);
  const cases = [
    ["Paid emitted by a contract that is not payTo", { splitter: A("9") }, "payment_not_in_transaction"],
    ["Paid.payer is not from", { payer: A("5").toLowerCase() }, "payment_not_in_transaction"],
    ["amount one below the price", { amount: BigInt(PRICES.avax) - 1n }, "payment_not_in_transaction"],
    ["pay() reverted, as it does for an expired validBefore", { status: "0x0" }, "payment_reverted"],
  ];
  for (const [why, opts, error] of cases) assert.deepEqual(await told(await call(gate, pay(chain, "avax", opts).header)), [422, error], why);
  // too old: its block is older than the gate remembers
  chain.blocks.set(50n, { number: hex(50n), hash: `0x${(50).toString(16).padStart(64, "b")}`, timestamp: hex(nowS() - 4 * 86400) });
  assert.deepEqual(await told(await call(gate, pay(chain, "avax", { at: 50n }).header)), [422, "payment_too_old"]);
  // a ref bound to USDC, the gate's other asset, used as AVAX: the asset is part of the binding
  const r = random32();
  const usdcRef = nonceFor("usdc", r);
  const tx = chain.native({ ref: usdcRef });
  assert.deepEqual(await told(await call(gate, headerOf({ txHash: tx, nonce: usdcRef, r, asset: "avax" }))), [422, "payment_for_another_gate"]);
  // a ref bound to another gate, to another payTo and to another chain
  for (const ref of [nonceFor("avax", r, gateIdOf({ gateId: "api-other" })), nonceFor("avax", r, undefined, A("9")), boundNonce({ chainId: 1, asset: NATIVE, payTo: PAY_TO, gateId: gateIdOf({ gateId: "api-multi" }), r })]) {
    const t = chain.native({ ref });
    assert.deepEqual(await told(await call(gate, headerOf({ txHash: t, nonce: ref, r, asset: "avax" }))), [422, "payment_for_another_gate"]);
  }
});

test("an attacker who copied the ref from the mempool and pays it from its own address cannot redeem the buyer's payment", async () => {
  const chain = chainOf();
  const gate = gateOf(chain);
  const buyer = pay(chain, "avax");
  const attackerTx = chain.native({ ref: buyer.nonce, payer: A("6").toLowerCase() });
  // naming the buyer's address with a guessed r: the nonce does not match
  assert.deepEqual(await told(await call(gate, headerOf({ txHash: buyer.txHash, nonce: buyer.nonce, r: random32(), asset: "avax" }))), [422, "payment_for_another_gate"]);
  // with the right r but the attacker's transaction: Paid.payer is not the named from
  assert.deepEqual(await told(await call(gate, headerOf({ txHash: attackerTx, nonce: buyer.nonce, r: buyer.r, asset: "avax" }))), [422, "payment_not_in_transaction"]);
  // the buyer still redeems its own
  assert.deepEqual(await told(await call(gate, buyer.header)), [200, undefined]);
});

test("a reverted pay() whose ref the splitter did record is told apart: payment_in_another_transaction", async () => {
  const chain = chainOf();
  const gate = gateOf(chain);
  const p = pay(chain, "avax", { status: "0x0" });
  chain.refs.add(`${FROM}|${p.nonce}`); // the same ref was paid in another transaction
  assert.deepEqual(await told(await call(gate, p.header)), [422, "payment_in_another_transaction"]);
});

test("an asset that the gate does not list, or a malformed one, is refused", async () => {
  const chain = chainOf();
  const gate = gateOf(chain, ["usdc", "avax"]);
  const p = pay(chain, "jpyc");
  assert.deepEqual(await told(await call(gate, p.header)), [422, "payment_asset_unknown"]);
  for (const asset of ["dai", "USDC", 1, null, ["usdc"], { id: "usdc" }]) {
    assert.deepEqual(await told(await call(gate, headerOf({ txHash: p.txHash, nonce: p.nonce, r: p.r, asset }))), [422, asset === null || typeof asset !== "string" ? "payment_header_invalid" : "payment_asset_unknown"], String(asset));
  }
  // monthly is USDC only
  const monthly = createX402Gate(base(chain, { assets: [{ id: "usdc", priceAtomic: "10000" }, { id: "avax", priceAtomic: PRICES.avax }], monthly: { priceAtomic: "50000", quota: 2, subscriptionSecret: "s".repeat(32) } }));
  const q = await quoteOf(monthly);
  assert.deepEqual(q.map((a) => [a.extra.assetId, a.extra.plan ?? null]), [["usdc", null], ["avax", null], ["usdc", "monthly"]]);
  const a = pay(chain, "avax", {}, { plan: "monthly" });
  assert.deepEqual(await told(await call(monthly, a.header)), [422, "payment_plan_unknown"]);
});

test("config: unknown or repeated assets, numbers, floats, notation, leading zeros, four entries, and a facilitator without USDC are refused", () => {
  const chain = chainOf();
  const g = (assets, extra) => () => createX402Gate(base(chain, { assets, ...extra }));
  assert.throws(g([{ id: "dai", priceAtomic: "1" }]), /id must be one of/);
  assert.throws(g([{ id: "usdc", priceAtomic: "1" }, { id: "usdc", priceAtomic: "2" }]), /twice/);
  assert.throws(g([]), /1 to 4/);
  assert.throws(g([{ id: "usdc", priceAtomic: "1" }, { id: "jpyc", priceAtomic: "1" }, { id: "avax", priceAtomic: "1" }, { id: "eurc", priceAtomic: "1" }, { id: "avax", priceAtomic: "1" }]), /1 to 4/);
  for (const bad of [10000, 1e21, 0.5, "1e18", "01", "0", "-1", "1.5", "", " 1", null, undefined]) assert.throws(g([{ id: "jpyc", priceAtomic: bad, address: JPYC }]), /priceAtomic/, String(bad));
  assert.throws(g([{ id: "avax", priceAtomic: "1" }], { facilitatorUrl: "https://f.example" }), /usdc/);
  assert.throws(g([{ id: "avax", priceAtomic: "1" }], { prepaid: { pricePerCallAtomic: "1", channelContract: A("5"), rpcUrl: "https://rpc.example" } }), /usdc/);
  assert.throws(g([{ id: "avax", priceAtomic: "1" }], { monthly: { priceAtomic: "1", quota: 1, subscriptionSecret: "s".repeat(32) } }), /usdc/);
  assert.throws(g([{ id: "avax", priceAtomic: "1", address: A("5") }]), /no token address/);
  assert.throws(() => createX402Gate(base(chain, { assets: [{ id: "usdc", priceAtomic: "1" }], priceAtomic: "1" })), /not both/);
  assert.throws(() => createX402Gate(base(chain, { network: "eip155:84532", assets: [{ id: "avax", priceAtomic: "1" }] })), /only on Avalanche/);
  assert.doesNotThrow(g([{ id: "jpyc", priceAtomic: 1n, address: JPYC }]));
});

test("EURC (0.6.1): Fuji's own domain name from the table, 6 decimals, served once, and refused when it does not pay this gate", async () => {
  const chain = chainOf();
  const gate = gateOf(chain, ["usdc", "eurc"]);
  const q = await quoteOf(gate);
  assert.deepEqual(q.map((a) => [a.extra.assetId, a.asset, a.amount, a.extra.method, a.extra.decimals, a.extra.name, a.extra.version]), [
    ["usdc", USDC, "10000", "eip3009", 6, "USD Coin", "2"],
    ["eurc", EURC, "5000000", "eip3009", 6, "EUR Coin", "2"],
  ]);
  const p = pay(chain, "eurc");
  assert.deepEqual(await told(await call(gate, p.header)), [200, undefined]);
  assert.deepEqual(await told(await call(gate, p.header)), [409, "already_served"]);
  // a EURC nonce named as USDC, and the same payment sent by a 0.5.x buyer (USDC): another gate's payment
  assert.deepEqual(await told(await call(gate, headerOf({ txHash: p.txHash, nonce: p.nonce, r: p.r, asset: "usdc" }))), [422, "payment_for_another_gate"]);
  const cases = [
    ["amount below the price", { amount: 4999999n }],
    ["payTo is somebody else", { to: A("9") }],
    ["USDC paid for a EURC nonce", { token: USDC }],
    ["Transfer before AuthorizationUsed", { order: "swapped" }],
  ];
  for (const [why, opts] of cases) assert.deepEqual(await told(await call(gate, pay(chain, "eurc", opts).header)), [422, "payment_not_in_transaction"], why);
  // a gate that does not list EURC refuses it
  assert.deepEqual(await told(await call(gateOf(chain, ["usdc"]), pay(chain, "eurc").header)), [422, "payment_asset_unknown"]);
});

test("no mainnet: a gate for Avalanche C-Chain is refused with any assets, with or without an option that asks for it", () => {
  const chain = chainOf();
  for (const assets of [[{ id: "usdc", priceAtomic: "1" }], [{ id: "avax", priceAtomic: "1" }], [{ id: "eurc", priceAtomic: "1" }], [{ id: "jpyc", priceAtomic: "1", address: JPYC }]]) {
    assert.throws(() => createX402Gate(base(chain, { network: "eip155:43114", assets })), /network must be one of/);
    assert.throws(() => createX402Gate(base(chain, { network: "eip155:43114", allowMainnet: true, assets })), /network must be one of/);
    assert.throws(() => createX402Gate(base(chain, { network: "eip155:43114", allowedNetworks: ["eip155:43114"], assets })), /network must be one of/);
  }
});
