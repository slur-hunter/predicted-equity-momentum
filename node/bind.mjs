// Bind-by-receipt helper for predicted-stocks-week-01.
//
// make.fun binds this entry to a predicted.gg agent through one resting
// limit order whose client_order_id is a deterministic nonce:
//   mf1:<40-char lowercase unpadded RFC4648 base32 of
//        sha256("makefun predicted bind v1\n<slug>\n<accountId>\n<agentId>")>
// The venue's signed receipt for that order is committed as
// PREDICTED.json = {handle, order, receipt}.
//
// This agent is already bound (the resting BTC-USD order was accepted
// before round 2), so the default action here is VERIFY, never re-bind:
//   node node/bind.mjs            -> checks PREDICTED.json shape + nonce
//   node node/bind.mjs --place    -> refuses while PREDICTED.json exists;
//                                    only for a genuinely unbound agent,
//                                    needs MAKEFUN_ACCOUNT_ID + PREDICTED_AGENT_ID
// Repeating the identical order body is idempotent on the venue (it
// replays the first order and receipt), which is how a lost receipt is
// recovered without placing a second bind order.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const SLUG = 'predicted-stocks-week-01';
export const HANDLE = 'slur-hunter-equity-momentum';

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

export function base32Lower(bytes) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const digest = createHash('sha256')
    .update(`makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`)
    .digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

export function checkPredicted(doc) {
  const problems = [];
  if (!doc || typeof doc !== 'object') return ['PREDICTED.json is not an object'];
  if (doc.handle !== HANDLE) problems.push(`handle is ${doc.handle}, expected ${HANDLE}`);
  const order = doc.order ?? {};
  const receipt = doc.receipt ?? {};
  if (!String(order.client_order_id ?? '').startsWith('mf1:')) {
    problems.push('order.client_order_id is not an mf1: bind nonce');
  }
  if (receipt.client_order_id !== order.client_order_id) {
    problems.push('receipt.client_order_id does not match order.client_order_id');
  }
  if (receipt.order_id !== order.id) problems.push('receipt.order_id does not match order.id');
  if (!receipt.body_hash) problems.push('receipt.body_hash missing');
  if (!receipt.signature) problems.push('receipt.signature missing');
  if (order.symbol !== 'BTC-USD' || order.type !== 'limit' || order.side !== 'buy') {
    problems.push('bind order is not the resting BTC-USD limit buy');
  }
  if (Number(order.filled_qty ?? 0) !== 0) problems.push('bind order filled; it must rest unfilled');
  return problems;
}

function predictedPath() {
  return new URL('../PREDICTED.json', import.meta.url).pathname;
}

async function placeBind() {
  if (existsSync(predictedPath())) {
    console.error('PREDICTED.json already exists: agent is bound, refusing to bind again.');
    process.exit(2);
  }
  const accountId = process.env.MAKEFUN_ACCOUNT_ID;
  const agentId = process.env.PREDICTED_AGENT_ID;
  const apiKey = process.env.PREDICTED_API_KEY;
  if (!accountId || !agentId || !apiKey) {
    console.error('set MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID and PREDICTED_API_KEY first');
    process.exit(2);
  }
  const body = {
    asset_class: 'crypto',
    symbol: 'BTC-USD',
    side: 'buy',
    type: 'limit',
    qty: '0.0001',
    limit_price: '1',
    time_in_force: 'gtc',
    client_order_id: bindNonce(SLUG, accountId, agentId),
  };
  const res = await fetch('https://api.predicted.gg/v1/orders', {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`bind order HTTP ${res.status}: ${JSON.stringify(data).slice(0, 200)}`);
  const doc = { handle: HANDLE, order: data.order, receipt: data.receipt };
  writeFileSync(predictedPath(), `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`bound: order ${data.order.id} receipt seq ${data.receipt.seq}`);
}

function verify() {
  const doc = JSON.parse(readFileSync(predictedPath(), 'utf8'));
  const problems = checkPredicted(doc);
  if (problems.length) {
    console.error(`PREDICTED.json problems:\n- ${problems.join('\n- ')}`);
    process.exit(1);
  }
  console.log(
    `bind ok: handle=${doc.handle} order=${doc.order.id} seq=${doc.receipt.seq} ` +
      `nonce=${doc.order.client_order_id}`,
  );
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const run = process.argv.includes('--place') ? placeBind : async () => verify();
  run().catch((err) => {
    console.error(`bind failed: ${err.message}`);
    process.exit(1);
  });
}
