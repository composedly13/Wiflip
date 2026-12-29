"""Simulate frames from two transmit chains and note what the RippleSign code says about them.

python3 tests/make_cases.py path/to/ESP32-CSI-RippleSign cases.json
"""
import json
import sys

import numpy as np

sys.path.insert(0, sys.argv[1])
from ripplesign import ripple as rp  # noqa: E402

rng = np.random.default_rng(3)


def case(verdict, p, h2, sch, noise=0.03, n=4000, block=0, turn=0, weak=0, visits=()):
    """p: share of "+" frames, h2: strength of the second chain, sch: secondary channel (0 = buffer from 0 to 31, -32 to -1),
    block: change side every so many frames, turn: swing the ripple by so many degrees to each side, as movement does,
    weak: share of the frames in which the second chain is hardly received,
    visits: frames at which the router goes to the other side for 10 frames; the ripple is faint until shortly after."""
    k = np.arange(-32, 32)
    s = rng.random(n) < p
    if block:
        s = (np.arange(n) // block) % 2 == 0
    angle = np.radians(turn) * np.sin(6 * np.pi * np.arange(n) / n)
    h2 = np.where(np.arange(n) % 1000 < 1000 * weak, 0.05 * h2, h2)[:, None]
    for v in visits:
        s[v:v + 10] = ~s[v:v + 10]
        h2[v:v + 13] *= 0.3
    H = np.exp(0.8j) + np.where(s, 1, -1)[:, None] * h2 * np.exp(-2j * np.pi * k / 16) * np.exp(1j * angle)[:, None]
    H = H * (1 + 0.2 * np.cos(k / 20)) + noise * (rng.normal(size=(n, 64)) + 1j * rng.normal(size=(n, 64)))
    H[:, (abs(k) > 26) | (k == 0)] = 0
    a = np.abs(H)
    a = np.where(a > 0, np.clip(np.round(255 * a / a.max(1, keepdims=True)), 1, 255), 0).astype(int)
    x = a[:, np.any(a > 0, 0)].astype(float)
    x /= x.max(1, keepdims=True)
    P = rp.best_period(x, max_frames=10**9)[0]
    t = np.arange(n) * 0.0075
    buf = np.concatenate([a[:, 32:], a[:, :32]], 1) if sch == 0 else a
    return dict(verdict=verdict, away=len(visits), sch=sch, a=buf.tolist(), rate=float(np.mean(s[1:] != s[:-1])), exact=verdict != "noripple" and not weak and not visits,
                us=((t * 1e6 + 4294000000).astype(np.int64) % 2**32).tolist(),  # the board's 32-bit clock wraps on the way
                period=P, r2=float(np.median(rp.ripple_fit(x, P)[2])))


cases = [
    case("flips", 0.65, 0.5, 1),
    case("flips", 0.5, 0.4, 0),
    case("steady", 1, 0.5, 0),
    case("steady", 0.998, 0.5, 1),
    case("sometimes", 0.975, 0.5, 1),
    case("noripple", 0.5, 0, 0),
    case("runs", 1, 0.5, 1, block=700),
    case("steady", 1, 0.5, 1, turn=160),
    case("flips", 0.6, 0.5, 0, turn=160),
    case("flips", 0.6, 0.5, 1, weak=0.55),
    case("unclear", 1, 0.5, 1, weak=0.55),
    case("steady", 1, 0.3, 1, noise=0.05, visits=(1000, 2500)),
]
with open(sys.argv[2], "w") as f:
    json.dump(cases, f)
