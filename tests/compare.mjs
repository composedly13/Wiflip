// The page's analysis against the simulated truth and the RippleSign code: node tests/compare.mjs cases.json
import assert from 'node:assert';
import fs from 'node:fs';
import { analyse, parseFrame } from '../web/flip.js';

for (const c of JSON.parse(fs.readFileSync(process.argv[2]))) {
  const frames = c.a.map((a, i) => parseFrame(['C', i + 1, c.us[i], 0, i, c.sch, 0, Buffer.from(a).toString('base64')].join(',')));
  const r = analyse(frames);
  console.log(`${c.verdict}: found ${r.verdict}, rate ${r.rate.toFixed(4)} (true ${c.rate.toFixed(4)}), period ${r.period}, fit ${r.r2.toFixed(3)}`);
  assert.equal(r.verdict, c.verdict);
  if (c.away) assert.equal(r.away, c.away);
  assert.equal(r.period, c.period);
  assert(Math.abs(r.r2 - c.r2) < 0.002);
  if (c.exact) assert(Math.abs(r.rate - c.rate) < 1e-9);
}
