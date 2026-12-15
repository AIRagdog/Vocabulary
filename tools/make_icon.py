"""Erzeugt die App-Icons des Karteikastens.

Hintergrund: prozedural gemalte Acrylfläche. Oben links ein Himmel mit
pastellfarbenen Wolkenschlieren, unten rechts rosa Pinselstriche mit
pastosem Glanz. Darauf das Karten-Symbol als weiße Kontur.

    python tools/make_icon.py [ausgabeordner] [--seed N]

Ohne Ordner landen die Dateien in icons/. Braucht numpy, scipy und Pillow.
"""

import argparse
import math
import os

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter

S = 2048  # Arbeitsauflösung, wird am Ende heruntergerechnet


def hexrgb(h):
    return np.array([int(h[i:i + 2], 16) for i in (1, 3, 5)], float) / 255


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


# Farben aus den Vorlagen: Bild 1 (rosa Acryl) und Bild 2 (Pastellhimmel)
PINKS = [hexrgb(c) for c in ("#F7D3DE", "#F2B8CA", "#EC9DB6", "#E5809F", "#DD6990", "#D4567F")]
PINK_W = np.array([1.0, 1.4, 1.6, 1.5, 1.1, 0.7])
LAVENDER = hexrgb("#CDB9E0")
WHITE = hexrgb("#FFF8FA")
CLOUDS = [hexrgb(c) for c in ("#E9BFD0", "#F1CFC2", "#EEE4C8", "#B9B4DE", "#8E9FD6", "#C4E2F3", "#F4EEF4")]
SKY_STOPS = [(0.00, "#879DD6"), (0.22, "#7FBBE6"), (0.42, "#9ACDEC"), (0.56, "#D3CBE3"), (0.68, "#EFB9CB")]


def field(u, v):
    """0 = Himmel (oben links) ... 1 = Rosa (unten rechts)."""
    return 0.72 * v + 0.28 * u + 0.04 * np.sin(6.0 * u + 1.3) * np.cos(4.0 * v)


def sky_angle(u, v):
    return -0.30 + 0.34 * math.sin(2 * math.pi * (0.7 * u - 0.45 * v) + 0.6) + 0.16 * math.sin(2 * math.pi * 1.9 * v + 1.1)


class Canvas:
    def __init__(self, rng):
        self.rng = rng
        v, u = np.mgrid[0:S, 0:S] / S
        f = field(u, v)
        self.F = f
        stops_t = np.array([t for t, _ in SKY_STOPS])
        stops_c = np.array([hexrgb(c) for _, c in SKY_STOPS])
        self.C = np.stack([np.interp(f, stops_t, stops_c[:, i]) for i in range(3)], -1)
        # leichte, großflächige Farbschwankung wie dünn aufgetragene Grundierung
        n = gaussian_filter(rng.normal(0, 1, (S, S)), 60)
        self.C += (n / (n.std() + 1e-9) * 0.018)[..., None]
        self.H = np.zeros((S, S))
        self.G = np.zeros((S, S))

    def stroke(self, path, widths, color, partner, nb, alpha, height, gloss,
               blur=0.0, mix=0.35, dry=0.4, pile=0.5):
        rng = self.rng
        d = np.gradient(path, axis=0)
        d /= np.linalg.norm(d, axis=1, keepdims=True) + 1e-9
        nrm = np.stack([-d[:, 1], d[:, 0]], 1)
        pad = int(widths.max()) + int(3 * blur) + 6
        x0 = int(max(0, path[:, 0].min() - pad)); x1 = int(min(S, path[:, 0].max() + pad))
        y0 = int(max(0, path[:, 1].min() - pad)); y1 = int(min(S, path[:, 1].max() + pad))
        if x1 - x0 < 4 or y1 - y0 < 4:
            return
        w, h = x1 - x0, y1 - y0
        col = Image.new("RGB", (w, h)); msk = Image.new("L", (w, h), 0); hgt = Image.new("L", (w, h), 0)
        dc, dm, dh = ImageDraw.Draw(col), ImageDraw.Draw(msk), ImageDraw.Draw(hgt)
        N = len(path)
        bw = max(2, int(round(widths.max() / nb * 2.0)))
        for k in range(nb):
            o = -1 + 2 * (k + 0.5) / nb + rng.normal(0, 0.15 / nb)
            edge = abs(o)
            t0 = rng.uniform(0, 0.05) + 0.08 * edge ** 3
            t1 = 1 - rng.uniform(0, 0.06) - dry * rng.uniform(0, 1) * edge ** 2
            i0 = int(t0 * (N - 1)); i1 = max(i0 + 2, int(t1 * (N - 1)))
            pts = path[i0:i1] + nrm[i0:i1] * (o * widths[i0:i1, None] / 2) - [x0, y0]
            mk = rng.uniform(0, 1) ** 2.2 * mix
            light = rng.normal(0, 0.03)
            hb = height * (0.7 + 0.45 * edge ** 2 + rng.uniform(-0.15, 0.15))
            step = 3
            for s in range(0, len(pts) - 1, step):
                sp = pts[s:s + step + 1]
                if len(sp) < 2:
                    break
                t = (i0 + s) / (N - 1)
                m = min(1.0, mk + 0.25 * t * mix)  # zum Ende hin mischt sich mehr Partnerfarbe ein
                c = np.clip(color * (1 - m) + partner * m + light, 0, 1)
                seg = [tuple(p) for p in sp]
                dc.line(seg, fill=tuple(int(v * 255) for v in c), width=bw, joint="curve")
                dm.line(seg, fill=255, width=bw, joint="curve")
                hv = hb * (1 + pile * smoothstep(0.55, 1.0, t))
                dh.line(seg, fill=int(np.clip(hv, 0, 1) * 255), width=bw, joint="curve")
        cm = np.asarray(col, float) / 255
        mm = np.asarray(msk, float) / 255
        hh = np.asarray(hgt, float) / 255
        if blur > 0:
            mb = gaussian_filter(mm, blur)
            cm = np.stack([gaussian_filter(cm[..., i] * mm, blur) for i in range(3)], -1) / (mb[..., None] + 1e-6)
            hh = gaussian_filter(hh * mm, blur) / (mb + 1e-6)
            mm = mb
        a = mm * alpha
        sl = (slice(y0, y1), slice(x0, x1))
        self.C[sl] = self.C[sl] * (1 - a[..., None]) + cm * a[..., None]
        self.H[sl] = self.H[sl] * (1 - a) + hh * a
        self.G[sl] = self.G[sl] * (1 - a) + gloss * a

    def lit(self):
        rng = self.rng
        # feines Leinwandkorn, vor allem im Himmel sichtbar
        v, u = np.mgrid[0:S, 0:S]
        weave = np.sin(u * 2 * np.pi / 6.0) * np.sin(v * 2 * np.pi / 6.0)
        grain = gaussian_filter(rng.normal(0, 1, (S, S)), 1.0)
        sky = 1 - smoothstep(0.45, 0.7, self.F)
        H = self.H + (0.012 * weave + 0.010 * grain) * (0.4 + 0.6 * sky)
        Hs = gaussian_filter(H, 1.4)
        gy, gx = np.gradient(Hs)
        k = 9.0
        nx, ny, nz = -gx * k, -gy * k, np.ones_like(Hs)
        ln = np.sqrt(nx * nx + ny * ny + 1)
        nx, ny, nz = nx / ln, ny / ln, nz / ln
        L = np.array([-0.55, -0.62, 0.56]); L /= np.linalg.norm(L)
        diff = nx * L[0] + ny * L[1] + nz * L[2]
        shade = 1 + 0.65 * (diff - L[2])
        Hv = L + np.array([0, 0, 1.0]); Hv /= np.linalg.norm(Hv)
        spec = np.clip(nx * Hv[0] + ny * Hv[1] + nz * Hv[2], 0, 1) ** 36
        spec *= 0.55 * (0.15 + 0.85 * self.G)
        out = self.C * shade[..., None] + spec[..., None]
        return np.clip(out, 0, 1)


def paint(seed):
    rng = np.random.default_rng(seed)
    cv = Canvas(rng)

    def flow_path(u, v, L):
        N = max(24, int(L / 8))
        step = L / (N - 1)
        x, y = u * S, v * S
        pts = []
        for _i in range(N):
            pts.append((x, y))
            th = sky_angle(x / S, y / S)
            x += math.cos(th) * step; y += math.sin(th) * step
        return np.array(pts), np.linspace(0, 1, N)

    def sky_point():
        for _try in range(30):
            u, v = rng.uniform(-0.25, 1.05), rng.uniform(-0.05, 0.95)
            if field(u, v) < 0.6 + rng.normal(0, 0.05):
                break
        return u, v

    def cloud_colour(u, v):
        pinkish = smoothstep(0.2, 0.6, field(u, v))
        weights = np.array([0.8 + 2.5 * pinkish, 0.6 + 2.0 * pinkish, 0.8, 1.2, 1.4 - pinkish, 1.3, 1.2])
        return CLOUDS[rng.choice(len(CLOUDS), p=weights / weights.sum())]

    # 1a) Wolkenbänke (Bild 2): breit, sehr weich, geben dem Himmel Tiefe
    for _ in range(46):
        u, v = sky_point()
        path, t = flow_path(u, v, rng.uniform(0.3, 0.7) * S)
        widths = rng.uniform(0.05, 0.11) * S * np.sin(np.pi * t) ** 1.2 + 2
        cv.stroke(path, widths, cloud_colour(u, v), CLOUDS[rng.integers(len(CLOUDS))], nb=8,
                  alpha=rng.uniform(0.22, 0.42), height=0.04, gloss=0.0, blur=rng.uniform(14, 24),
                  mix=0.5, dry=0.3, pile=0.0)

    # 1b) Wolkenschlieren: lange, geschwungene, weich verwischte Züge
    for _ in range(210):
        u, v = sky_point()
        path, t = flow_path(u, v, rng.uniform(0.15, 0.45) * S)
        widths = rng.uniform(0.008, 0.028) * S * np.sin(np.pi * t) ** 1.0 + 2
        cv.stroke(path, widths, cloud_colour(u, v), CLOUDS[rng.integers(len(CLOUDS))], nb=10,
                  alpha=rng.uniform(0.25, 0.55), height=0.1, gloss=0.05, blur=rng.uniform(2.5, 6.0),
                  mix=0.5, dry=0.5, pile=0.1)

    # 2) Rosa Pinseltupfer (Bild 1): breite, pastose, ineinander geschobene Striche
    petals = []
    while len(petals) < 660:
        u, v = rng.uniform(-0.08, 1.08), rng.uniform(-0.05, 1.1)
        p = smoothstep(0.36, 0.68, field(u, v) + rng.normal(0, 0.035))
        if rng.uniform() < p:
            petals.append((u, v))
    petals.sort(key=lambda q: field(*q) + rng.normal(0, 0.08))  # grob von hinten nach vorne
    for u, v in petals:
        edge_zone = 1 - smoothstep(0.42, 0.6, field(u, v))  # am Übergang kleiner und heller
        L = rng.uniform(0.09, 0.19) * S * (1 - 0.35 * edge_zone)
        W = rng.uniform(0.045, 0.085) * S * (1 - 0.35 * edge_zone)
        ang = rng.normal(-2.0, 0.45) if rng.uniform() < 0.7 else rng.normal(-1.15, 0.35)
        bend = rng.normal(0, 0.7)
        N = max(16, int(L / 5))
        t = np.linspace(0, 1, N)
        th = ang + bend * (t - 0.5)
        stp = L / (N - 1)
        x = np.concatenate([[0], np.cumsum(np.cos(th[:-1]) * stp)])
        y = np.concatenate([[0], np.cumsum(np.sin(th[:-1]) * stp)])
        x += u * S - x.mean(); y += v * S - y.mean()
        widths = W * np.sqrt(np.clip(t / 0.22, 0, 1)) * (1 - t) ** 0.45 + 2
        f = field(u, v)
        deep = smoothstep(0.5, 0.95, f)
        w = PINK_W * np.array([1.6 - deep, 1.3 - 0.5 * deep, 1, 0.8 + 0.5 * deep, 0.6 + 0.8 * deep, 0.4 + 0.9 * deep])
        w = np.clip(w, 0.05, None)
        r = rng.uniform()
        if r < 0.06:
            color = LAVENDER
        elif r < 0.12:
            color = WHITE
        else:
            color = PINKS[rng.choice(len(PINKS), p=w / w.sum())]
        r2 = rng.uniform()
        partner = WHITE if r2 < 0.65 else (LAVENDER if r2 < 0.75 else PINKS[rng.integers(len(PINKS))])
        cv.stroke(np.stack([x, y], 1), widths, color, partner, nb=int(rng.integers(18, 28)),
                  alpha=1.0, height=rng.uniform(0.45, 0.8), gloss=1.0, blur=1.0, mix=0.7, dry=0.35, pile=0.6)

    return cv.lit()


# ---------------------------------------------------------------- Symbol

# Maße in 512er-Einheiten, gemessen am bisherigen Icon
FRONT = (92, 152, 380, 380)
BACK = (132, 102, 420, 316)
RADIUS = 32
LINES = [(142, 233.5, 328), (142, 279.5, 277), (142, 326, 308)]  # x0, y, x1 der Linienmitte
STROKE = 18


def symbol_mask(scale, center=(256, 241)):
    """Weiße Kontur der zwei Karten plus die drei Textzeilen, als 0..1-Maske in S x S."""
    f = S / 512

    def tr(x, y):
        return ((center[0] + (x - center[0]) * scale) * f, (center[1] + (y - center[1]) * scale) * f)

    def rrect(box, inset):
        x0, y0 = tr(box[0], box[1]); x1, y1 = tr(box[2], box[3])
        i = inset * scale * f
        im = Image.new("L", (S, S), 0)
        ImageDraw.Draw(im).rounded_rectangle((x0 + i, y0 + i, x1 - i, y1 - i),
                                             radius=max(1, (RADIUS - inset) * scale * f), fill=255)
        return np.asarray(im, float) / 255

    front, front_in = rrect(FRONT, 0), rrect(FRONT, STROKE)
    back, back_in = rrect(BACK, 0), rrect(BACK, STROKE)
    ring_front = np.clip(front - front_in, 0, 1)
    ring_back = np.clip(back - back_in - front, 0, 1)  # nur der sichtbare Teil der hinteren Karte
    lines = Image.new("L", (S, S), 0)
    dl = ImageDraw.Draw(lines)
    sw = STROKE * scale * f
    for x0, y, x1 in LINES:
        a, b = tr(x0, y), tr(x1, y)
        dl.line((a, b), fill=255, width=int(round(sw)))
        for p in (a, b):
            dl.ellipse((p[0] - sw / 2, p[1] - sw / 2, p[0] + sw / 2, p[1] + sw / 2), fill=255)
    return np.clip(ring_front + ring_back + np.asarray(lines, float) / 255, 0, 1)


def compose(bg, scale):
    m = symbol_mask(scale)
    # weicher Schatten plus breiter Hof, damit Weiß auch auf hellen Tupfern trägt
    near = gaussian_filter(np.roll(m, int(S * 0.005), axis=0), S * 0.007)
    halo = gaussian_filter(m, S * 0.022)
    sh = np.clip(0.42 * near + 0.5 * halo / (halo.max() + 1e-9), 0, 0.6)
    shadow_col = hexrgb("#4B3366")
    out = bg * (1 - sh[..., None]) + shadow_col * sh[..., None]
    out = out * (1 - m[..., None]) + 1.0 * m[..., None]
    return Image.fromarray((np.clip(out, 0, 1) * 255 + 0.5).astype(np.uint8))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out", nargs="?", default=os.path.join(os.path.dirname(__file__), "..", "icons"))
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--background", action="store_true", help="auch den Hintergrund ohne Symbol speichern")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    bg = paint(args.seed)
    if args.background:
        Image.fromarray((bg * 255 + 0.5).astype(np.uint8)).resize((1024, 1024), Image.LANCZOS).save(
            os.path.join(args.out, "_background-1024.png"))
    normal = compose(bg, 1.0)
    maskable = compose(bg, 0.8)
    for size in (512, 192, 180):
        normal.resize((size, size), Image.LANCZOS).save(os.path.join(args.out, f"icon-{size}.png"), optimize=True)
    maskable.resize((512, 512), Image.LANCZOS).save(os.path.join(args.out, "icon-maskable-512.png"), optimize=True)


if __name__ == "__main__":
    main()
