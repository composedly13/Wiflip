import { analyse, parseFrame, R2_MIN, SETTLE_S } from './flip.js';
import { Device } from './device.js';
import { exampleFrames } from './example.js';

const MEASURE_S = 30, $ = (id) => document.getElementById(id);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let dev = null, timer = 0, frames = [], began = 0, run = 0, fails = 0;

/* ---- drawing ---- */
const NS = 'http://www.w3.org/2000/svg';
const dots = Array.from({ length: 200 }, (_, i) => {
  const c = document.createElementNS(NS, 'circle');
  c.setAttribute('cx', (i % 20) * 40 + 20); c.setAttribute('cy', Math.floor(i / 20) * 40 + 20); c.setAttribute('r', 15);
  $('dots').append(c);
  return c;
});
const paint = (cls) => dots.forEach((d, i) => d.setAttribute('class', cls(i)));
const empty = () => paint(() => 'none');
const paintSigns = (r) => {
  const from = Math.max(0, r.signs.length - 200);
  const judged = r.verdict !== 'noripple';
  paint((i) => (from + i >= r.signs.length ? 'none' : !judged || r.r2s[from + i] < R2_MIN ? 'dim' : r.signs[from + i] > 0 ? 'a' : 'b'));
};
const line = (v) => v.map((y, i) => (i ? 'L' : 'M') + (i * 800 / (v.length - 1)).toFixed(1) + ' ' + (215 - y * 200).toFixed(1)).join('');
// Share of side A in 300 slices of the whole check, as black bars from the bottom
function timeline(r) {
  const n = 300, a = new Array(n).fill(0), all = new Array(n).fill(0), t0 = r.t[0], len = r.t[r.t.length - 1] - t0 || 1;
  r.signs.forEach((s, i) => { if (r.r2s[i] < R2_MIN) return; const k = Math.min(n - 1, Math.floor((r.t[i] - t0) / len * n)); all[k]++; if (s > 0) a[k]++; });
  const bar = (h, k) => (h ? `M${(k * 800 / n).toFixed(2)} 60V${(60 - 60 * h).toFixed(1)}h${(800 / n + 0.2).toFixed(2)}V60z` : '');
  return [a.map((v, k) => bar(all[k] ? v / all[k] : 0, k)).join('') || 'M0 0', all.map((v, k) => bar(v ? 0 : 1, k)).join('') || 'M0 0'];
}
const pct = (x) => (100 * x >= 9.95 ? Math.round(100 * x) : (100 * x).toFixed(1)) + '%';

function show(step) { document.querySelectorAll('[data-step]').forEach((e) => { e.hidden = !e.dataset.step.split(' ').includes(step); }); }
function say(title, text) { $('title').textContent = title; $('text').textContent = text; }
function problem(text) { $('problem').textContent = text; $('problem').hidden = !text; }

/* ---- result ---- */
const RESULT = {
  flips: ['Your router flips like a coin.', 'The Wi-Fi signal keeps switching between two shapes, frame by frame. A sensor that compares frames can read this as movement, even in an empty room.'],
  sometimes: ['Your router flips now and then.', 'Most frames keep the same shape, and some switch. Run the check once more with nobody moving to see if it stays that way.'],
  steady: ['Your router holds steady.', 'The signal has a ripple, and it stays on the same side. The router does not flip at random.'],
  runs: ['Your router flips, then stays.', 'The signal keeps one shape for a while and then switches to the mirrored one. Each switch can look like a short movement.'],
  noripple: ['No ripple to flip.', 'The signal shows no clear ripple, so there is nothing that could switch sides. A router with one transmit antenna looks like this.'],
  unclear: ['Too unsettled to tell.', 'There is a ripple, but too few frames show it clearly. Move the board, keep the room still and check again.'],
};
function result(r, example) {
  const judged = ['flips', 'sometimes', 'steady', 'runs'].includes(r.verdict);
  const like = r.verdict === 'flips' && Math.abs(r.rate - r.expected) > 0.1;
  say(example ? 'This router flips like a coin.' : like ? 'Your router keeps flipping.' : RESULT[r.verdict][0], RESULT[r.verdict][1] + (r.verdict === 'steady' && r.away ? ` ${r.away === 1 ? 'Once' : r.away === 2 ? 'Twice' : r.away + ' times'} it took another shape for a moment, which can look like a short movement.` : '') + (judged && r.moved ? ' The shape also shifted smoothly during the check, as it does when someone moves. That is not a flip and was not counted.' : ''));
  paintSigns(r);
  $('numbers').hidden = !judged;
  if (judged) {
    $('rate').textContent = pct(r.rate);
    $('coin').textContent = 'of neighbouring frames switched.' + (Math.min(r.p, 1 - r.p) < 0.02 ? '' : ` A random coin with the same bias would give ${pct(r.expected)}.`);
    $('sideA').textContent = pct(r.p) + ' on side A'; $('sideB').textContent = pct(1 - r.p) + ' on side B';
  }
  $('shapes').hidden = !judged;
  if (judged) {
    const [black, grey] = timeline(r);
    $('time').setAttribute('d', black); $('unclear').setAttribute('d', grey);
    $('lineA').setAttribute('d', r.plus ? line(r.plus) : ''); 
    $('lineB').setAttribute('d', r.minus && r.p < 0.995 ? line(r.minus) : '');
  }
  $('basis').textContent = example
    ? 'This is an example. It uses shapes measured with an ipTIME AX2004T, and the order of the frames is simulated.'
    : `${r.frames.toLocaleString('en')} frames in ${MEASURE_S} seconds. The dots are the last 200. Ripple period ${r.period} subcarriers, median fit ${r.r2.toFixed(2)}.${r.changes ? ` Changes of side: ${r.changes.toLocaleString('en')}, typical turn ${Math.round(r.jump)} of 180 degrees.` : ''}`;
  $('copy').onclick = async () => {
    const model = $('model').value.trim() || 'My router';
    const what = judged ? `${pct(r.rate)} of neighbouring frames switched (a random coin: ${pct(r.expected)})` : RESULT[r.verdict][0];
    try { await navigator.clipboard.writeText(`${model}: ${what}`); $('copy').textContent = 'Copied'; } catch { problem('The browser did not allow copying.'); }
  };
  $('copy').textContent = 'Copy result';
  $('save').onclick = () => {
    const rows = ['n,t_us,secondary_channel,first_word_invalid,' + Array.from({ length: 64 }, (_, k) => 'a' + k).join(',')];
    for (const f of frames) rows.push([f.n, f.us, f.sch, f.fwi ? 1 : 0, ...f.a].join(','));
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([rows.join('\n') + '\n'], { type: 'text/csv' }));
    const model = $('model').value.trim().replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[-.]+|[-.]+$/g, '');
    link.download = `wiflip-recording${model && '-' + model}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  };
  $('again').textContent = example ? 'Connect a board' : 'Check again';
  $('again').onclick = example ? home : askWifi;
  window.lastResult = r;
  show('result');
  $('share').hidden = $('copy').hidden = $('save').hidden = Boolean(example);
}

/* ---- steps ---- */
function home() {
  stop(); problem(''); empty();
  say('Does your router flip like a coin?', 'Some routers change the shape of their signal at random from one frame to the next. Motion sensors that use Wi-Fi can mistake that for a person. Plug in an ESP32-S3 and find out in under a minute.');
  show('serial' in navigator ? 'home' : 'browser');
}
function stop() { run++; clearInterval(timer); }

async function connect() {
  problem('');
  dev = dev || new Device(onLine, lost);
  try { await dev.close(); } catch { /* not open yet */ }
  try { await dev.choose(); } catch { return; } // the list was closed without a choice
  say('Looking at your board.', 'This takes a few seconds.');
  show('busy');
  try { await dev.open(); } catch { home(); problem('The port could not be opened. Something else is using the board: close other tabs with this page and any serial monitor, unplug the board, plug it in again and retry.'); return; }
  if (await dev.hasFirmware()) { askWifi(); return; }
  say('Put the checker on this board?', 'This replaces the program that is on the board now. Use a spare one. It takes about 20 seconds.');
  show('install');
}

async function install() {
  problem('');
  say('Installing the checker.', 'Keep the cable plugged in.');
  show('busy');
  await dev.close();
  try {
    await dev.install(firmware(), (p) => paint((i) => (i < p * 200 ? 'a' : 'none')));
  } catch (e) {
    empty();
    say('The checker is not installed yet.', 'Hold the BOOT button, press RESET once, let go of BOOT, then try again.');
    show('install');
    problem(e.message === 'WRONG_CHIP' ? 'This board is not an ESP32-S3. Only that chip works for now.' : 'The board did not answer: ' + e.message);
    return;
  }
  say('Starting the checker.', 'If nothing happens, press RESET on the board once.');
  if (await dev.reopen()) { empty(); askWifi(); return; }
  home();
  problem('The checker is installed, but the board did not come back. Press RESET, then connect again.');
}
function firmware() {
  return JSON.parse($('firmware').textContent).map((f) => ({ address: f.address, data: Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0)) }));
}

function askWifi() {
  stop(); problem(''); empty();
  say('Which router should it check?', 'Use the 2.4 GHz network. The name and password go to the board over the cable, stay in its memory only and are wiped when the check ends.');
  show('wifi');
  $('ssid').focus();
}
function country() {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone, known = { 'Asia/Seoul': 'KR', 'Asia/Tokyo': 'JP' }[zone];
  const region = known || (navigator.language.split('-').find((p, i) => i && /^[A-Z]{2}$/.test(p)));
  return region || '01';
}
async function measure(e) {
  e.preventDefault();
  problem('');
  const name = $('ssid').value, password = $('password').value;
  if (new TextEncoder().encode(name).length > 32) { problem('A network name has at most 32 bytes.'); return; }
  if (password && password.length < 8) { problem('A Wi-Fi password has at least 8 characters.'); return; }
  stop(); frames = []; began = 0; fails = 0;
  $('model').value = ''; // the next check may be of another router
  const mine = run;
  say('Joining your router.', 'Leave the board where it is and keep the room still.');
  show('measure'); $('left').textContent = '';
  try { await dev.join(country(), name, password); } catch { lost(); return; }
  setTimeout(() => { if (mine === run && !began) giveUp('The board could not get an address from the router within 40 seconds.'); }, 40000);
}
function giveUp(text) { dev.send('STOP').catch(() => {}); askWifi(); problem(text); }

function onLine(l) {
  const p = l.split(',');
  if (p[0] === 'IP' && !began) {
    began = performance.now();
    $('password').value = '';
    say('Watching your router.', 'Every dot is one Wi-Fi frame. A steady router fills the board with one color.');
    timer = setInterval(tick, 500);
  } else if (p[0] === 'DISC' && !$('stepMeasure').hidden) {
    fails++;
    if (began) { giveUp('The board lost the connection during the check. Move it closer to the router and try again.'); return; }
    if (fails < 4) return;
    giveUp(p[1] === '201' ? 'The board cannot find that network. Check the name, and that it is a 2.4 GHz network.'
      : ['2', '15', '202', '204', '205', '210', '211'].includes(p[1]) ? 'The router turned the board away. Check the password. A network that allows only WPA3 may not work.'
        : `The board could not join (reason ${p[1]}).`);
  } else if (p[0] === 'C' && began && !$('stepMeasure').hidden && performance.now() - began > SETTLE_S * 1000) {
    const f = parseFrame(l);
    if (f) frames.push(f);
  }
}
function tick() {
  const left = Math.ceil(SETTLE_S + MEASURE_S - (performance.now() - began) / 1000);
  $('left').textContent = left > MEASURE_S ? 'Settling in' : `${Math.max(left, 0)} seconds left`;
  const r = frames.length >= 200 ? analyse(frames) : null;
  if (left > 0) { if (r) paintSigns(r); return; }
  stop();
  dev.send('STOP').catch(() => {});
  if (!r) { askWifi(); problem(`Only ${frames.length} frames arrived. Move the board closer to the router and try again.`); return; }
  result(r);
}
function lost() { home(); problem('The board was unplugged.'); }

async function example() {
  stop(); problem('');
  const mine = run, all = exampleFrames(1200);
  say('Watching a router.', 'Every dot is one Wi-Fi frame. A steady router fills the board with one color.');
  show('busy');
  const r = analyse(all);
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const from = r.signs.length - 200;
    for (let n = 2; n <= 200; n += 2) {
      paint((i) => (i < n ? (r.signs[from + i] > 0 ? 'a' : 'b') : 'none'));
      await wait(40);
      if (mine !== run) return;
    }
  }
  result(r, true);
}

$('connect').onclick = connect;
document.querySelectorAll('[data-example]').forEach((b) => { b.onclick = example; });
$('install').onclick = install;
$('skip').onclick = home;
$('form').onsubmit = measure;
$('cancel').onclick = () => { dev.send('STOP').catch(() => {}); askWifi(); };
home();
