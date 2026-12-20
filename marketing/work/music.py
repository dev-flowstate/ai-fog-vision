"""Synthesise an original ambient score (no samples): warm pad, sub, soft pulse, riser and logo hit."""

import sys
import wave

import numpy as np

SR = 48000
DUR = float(sys.argv[2]) if len(sys.argv) > 2 else 44.0
OUT = sys.argv[1]
HIT = float(sys.argv[3]) if len(sys.argv) > 3 else 6.0  # logo reveal time (s)
t = np.arange(int(SR * DUR)) / SR


def note(n):  # MIDI -> Hz
    return 440.0 * 2 ** ((n - 69) / 12)


def env(start, length, attack, release):
    e = np.zeros_like(t)
    s = int(start * SR)
    l = max(0, min(int(length * SR), len(t) - s))
    if l == 0:
        return e
    seg = np.ones(l)
    a = min(int(attack * SR), l // 2)
    r = min(int(release * SR), l - a)
    if a:
        seg[:a] = np.linspace(0, 1, a) ** 2
    if r:
        seg[-r:] *= np.linspace(1, 0, r) ** 1.5
    e[s:s + l] = seg
    return e


left = np.zeros_like(t)
right = np.zeros_like(t)

# Chord progression (A minor feel): Am9, Fmaj7, Cadd9, G6 — 5.5 s each, overlapping.
chords = [[57, 60, 64, 67, 71], [53, 57, 60, 64, 69], [48, 55, 60, 62, 67], [55, 59, 62, 64, 67]]
step = 5.5
k = 0
start = 0.0
while start < DUR:
    ch = chords[k % 4]
    e = env(start, min(step + 2.5, DUR - start), 1.8, 2.4)
    for j, n in enumerate(ch):
        f = note(n)
        for det, pan in ((-0.12, 0.3), (0.0, 0.5), (0.11, 0.7)):
            ph = np.random.default_rng(k * 10 + j).uniform(0, 2 * np.pi)
            v = (np.sin(2 * np.pi * f * (1 + det / 100) * t + ph) + 0.25 * np.sin(4 * np.pi * f * t + ph)) * e * 0.022
            v *= 0.85 + 0.15 * np.sin(2 * np.pi * 0.11 * t + j)  # slow movement
            left += v * (1 - pan)
            right += v * pan
    sub = np.sin(2 * np.pi * note(ch[0] - 12) * t) * e * 0.06
    left += sub
    right += sub
    k += 1
    start += step

# Soft pulse (heartbeat kick) after the logo hit, until near the end.
bpm = 92
beat = 60 / bpm
for b in np.arange(HIT, DUR - 3.0, beat):
    s = int(b * SR)
    n = int(0.35 * SR)
    if s + n >= len(t):
        break
    tt = np.arange(n) / SR
    kick = np.sin(2 * np.pi * (45 + 70 * np.exp(-tt * 30)) * tt) * np.exp(-tt * 9) * 0.16
    left[s:s + n] += kick
    right[s:s + n] += kick

# Riser into the logo hit + hit.
rng = np.random.default_rng(3)
noise = rng.normal(0, 1, len(t))
rise = env(max(0.0, HIT - 2.2), 2.2, 2.0, 0.05) * 0.05
smooth = np.convolve(noise, np.ones(24) / 24, mode="same")
left += smooth * rise
right += np.roll(smooth, 200) * rise
s = int(HIT * SR)
n = int(2.5 * SR)
tt = np.arange(n) / SR
hit = (np.sin(2 * np.pi * 55 * tt) * 0.35 + np.sin(2 * np.pi * 110 * tt) * 0.12) * np.exp(-tt * 2.2)
left[s:s + n] += hit[: len(t) - s]
right[s:s + n] += hit[: len(t) - s]

# Simple stereo delay "space".
for d, g in ((0.23, 0.28), (0.41, 0.18), (0.67, 0.1)):
    dl = int(d * SR)
    left[dl:] += right[:-dl] * g
    right[dl:] += left[:-dl] * g * 0.9

mix = np.stack([left, right], axis=1)
fade = np.ones(len(t))
fi, fo = int(1.2 * SR), int(3.0 * SR)
fade[:fi] = np.linspace(0, 1, fi)
fade[-fo:] = np.linspace(1, 0, fo)
mix *= fade[:, None]
mix /= max(1e-6, np.abs(mix).max()) / 0.85
with wave.open(OUT, "wb") as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes((mix * 32767).astype(np.int16).tobytes())
print("music", OUT, DUR)
