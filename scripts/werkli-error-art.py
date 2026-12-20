from itertools import pairwise
from math import cos, pi, radians, sin
from pathlib import Path

import cairo
import gi
from PIL import Image

gi.require_version("Rsvg", "2.0")
from gi.repository import Rsvg

ink = "#0B463D"
mint = "#58D3A1"
cream = "#FFF1CF"
orange = "#FA9951"
gold = "#FFB940"


def g(t, s):
    return f'<g transform="{t}">{s}</g>'


def at(x, y, s, a=0, k=1):
    return g(f"translate({x} {y}) rotate({a}) scale({k})", s)


def p(d, f="none", w=4, c=ink):
    return f'<path d="{d}" fill="{f}" stroke="{c}" stroke-width="{w}"/>'


def r(x, y, w, h, f, b=6):
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{b}" fill="{f}" stroke="{ink}" stroke-width="4"/>'


def dot(x, y, n, f, w=0):
    return f'<circle cx="{x}" cy="{y}" r="{n}" fill="{f}" stroke="{ink}" stroke-width="{w}"/>'


def shadow(x, w, y=178):
    return f'<ellipse cx="{x}" cy="{y}" rx="{w}" ry="5" fill="{ink}" opacity=".12"/>'


def ease(t, a, b):
    u = max(0, min(1, (t - a) / (b - a)))
    return u * u * (3 - 2 * u)


def key(t, *pts):
    v = pts[0][1]
    for (a, x), (b, y) in pairwise(pts):
        v += (y - x) * ease(t, a, b)
    return v


def pop(t, start):
    return key(t, (start, 0), (start + 0.14, 1.16), (start + 0.27, 1))


def rays(x, y, s, a=0):
    return at(
        x,
        y,
        p("M-3 0 -12 -24 -2 -26ZM6 1 11 -23 20 -19ZM13 7 30 -9 35 0Z", orange, 0),
        a,
        max(0.0001, s),
    )


def bird(x, y, k=1, a=0, wing=0, blink=0, legs=(0, 0), squish=1, fold=1):
    feet = ""
    for dx, ang in zip((50, 79), legs):
        d = "M-3 0H4L2 17H7Q14 17 14 23H-6Z"
        feet += at(dx, 94, p(d, gold, 5), ang)
    body = p(
        "M33 87Q34 61 48 47C52 29 63 18 78 18C94 18 104 31 104 46Q100 54 102 63C105 86 86 104 63 104Q44 104 33 87Z",
        cream,
        6,
    )
    body += p("M48 47C52 29 63 18 78 18C91 18 99 26 102 36Q82 26 62 47Z", orange, 0)
    body += p("M76 57Q82 52 90 55Q86 65 76 57Z", orange, 0)
    body += dot(87, 44, 5.5, ink) if not blink else p("M82 45q5-5 10 0", w=3)
    beak = p("M100 36 118 44 100 54", gold, 4) + p("M99 38 114 44 99 51Z", gold, 0)
    feather = p(
        "M9 89 26 58Q38 36 66 43Q74 45 68 58Q61 75 37 78L16 100 19 88Z", mint, 6
    ) + p("M11 87 28 58Q38 38 66 45Q72 46 68 53Q62 61 47 59L29 78 34 66Z", "#ACEEB7", 0)
    return g(
        f"translate({x} {y}) scale({k} {k}) rotate({a}) scale(1 {squish}) translate(-64 -118)",
        feet
        + beak
        + body
        + g(
            f"translate(64 51) rotate({wing}) scale({fold}) translate(-64 -51)", feather
        ),
    )


def rack(x, y, a=0, on=1):
    panel = r(0, 0, 142, 40, "#33766B", 10) + r(0, 0, 142, 33, "#C6F3E2", 9)
    panel += p("M15 12v9m10-9v9m10-9v9m10-9v9m10-9v9")
    panel += dot(106, 16, 6, mint if on else ink, 3) + dot(
        126, 16, 6, mint if on else ink, 3
    )
    return at(x, y, panel, a)


def dash(x, y, n):
    return at(x, y, p("M0 0h-26M-8 11h-7M1 22h-16", w=3, c="#419786"), 0, max(0.001, n))


def getaway(t):
    run = ease(t, 0.61, 1.12)
    chase = ease(t, 1.08, 1.56)
    clock = min(2.36, t)
    phase = (clock - 0.63) * pi * 4.85
    stride = sin(phase) * run
    px = 245 + 48 * ease(t, 0.64, 1.36) + 8 * ease(t, 1.6, 2.4)
    py = (
        148
        + 6 * ease(t, 0.38, 0.55)
        - run * (7 + 11 * stride**2)
        - 23 * sin(pi * ease(t, 0.56, 0.99))
    )
    tilt = key(t, (0, 0), (0.38, -6), (0.56, -4), (0.85, 17), (1.2, 9)) + 3 * stride
    paper = p("M-43 0V-101H18L43 -76V0Z", "#FFFFFF", 5) + p("M18 -101V-76H43", gold, 4)
    paper += p("M-28 -73h22m-22 17h54m-54 15h54m-54 15h33", w=5)
    feet = ""
    for j in [-1, 1]:
        dx = j * 17
        bend = j * stride
        end = dx + (24 if stride > 0 else 10) * bend
        h = 176 - py - 15 * max(0, -bend) - 18 * sin(pi * ease(t, 0.56, 0.99))
        green = "#328E77"
        feet += p(
            f"M{dx} -10L{dx + 14 * bend + 6} {h * 0.48}L{end} {h}", w=5, c=green
        ) + at(end, h, p("M-3 -5H4Q14 -5 14 2H-4Z", green, 2, green), bend * -24)
    page = at(px, py, feet + g(f"rotate({tilt})", paper))
    s = grounded(page, px, 18 * sin(pi * ease(t, 0.56, 0.99)))
    s += dash(px - 58, py - 55, run) + rays(
        142, 58, pop(t, 0.56) * (1 - ease(t, 1.16, 1.36))
    )
    step = sin(phase + 0.2) * chase
    if step < 0:
        step *= 0.42
    bx = 88 + 29 * chase + 13 * ease(t, 1.58, 2.36)
    art = bird(
        bx,
        176,
        1.12,
        key(t, (0, 0), (0.7, 0), (0.93, -10), (1.26, 12), (1.6, 8)),
        chase * (34 + 15 * cos(phase * 2)),
        0.73 < t < 0.82,
        (54 * step, -44 * step),
        squish=1 - 0.12 * sin(pi * ease(t, 0.66, 0.91)),
    )
    s += grounded(art, bx, 8 * step**2 + 18 * sin(pi * ease(t, 0.83, 1.15)))
    for j in range(4):
        x = (j * 95 - 260 * clock) % 380 + 10
        s += at(
            x,
            187 + j % 2 * 4,
            p("M-8 0h16", w=3, c="#9DC6B2"),
            0,
            max(0.001, run * (1 - ease(t, 2.1, 2.36)) * sin(pi * (x - 10) / 380)),
        )
    return s + dash(bx - 69, 120, chase)


def cast(center, contact, height, radius):
    air = min(1, height / 24)
    near = max(0, 1 - height / 8)
    return f'<ellipse cx="{center}" cy="177" rx="{49 - 16 * air}" ry="{4 + air}" fill="{ink}" opacity="{0.12 - 0.065 * air}"/><ellipse cx="{contact}" cy="177" rx="{radius}" ry="2.8" fill="{ink}" opacity="{0.21 * near}"/>'


def grounded(art, center, height):
    bottom, contact = footprint(art)
    return cast(center, contact, height, 23) + at(0, 177 - bottom - height, art)


def render(svg, width, height):
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, width, height)
    viewport = Rsvg.Rectangle()
    viewport.width = width
    viewport.height = height
    Rsvg.Handle.new_from_data(svg.encode()).render_document(
        cairo.Context(surface), viewport
    )
    return bytes(surface.get_data())


def footprint(art):
    frame = f'<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="832" viewBox="0 0 400 208" stroke-linecap="round" stroke-linejoin="round">{art}</svg>'
    alpha = render(frame, 1600, 832)[3::4].translate(
        bytes(int(i >= 128) for i in range(256))
    )
    bottom = alpha.rfind(b"\1") // 1600
    edge = alpha[(bottom - 12) * 1600 :]
    contact = [i % 1600 for i, c in enumerate(edge) if c]
    return (bottom + 1) / 4, (min(contact) + max(contact)) / 8


def unplug(t):
    strain = key(
        t,
        (0, 0),
        (0.18, 0),
        (0.46, 1),
        (0.63, 0.12),
        (0.95, 1.6),
        (1.10, 1.6),
        (1.29, 0),
    )
    k = 1.14
    a = -5 * strain + key(
        t, (1.19, 0), (1.68, -163), (1.86, -142), (2.05, -159), (2.25, -154)
    )
    rot = radians(a)
    if t < 1.10:
        x, y = 324, 93
        sy = (175 - y + k * 54 * sin(rot)) / (74 * k * cos(rot))
        bx = x - k * (54 * cos(rot) + 74 * sy * sin(rot))
        by = 175
    else:
        sy = key(t, (1.10, 0.879), (1.27, 1), (1.60, 1), (1.68, 0.88), (1.81, 1))
        cx = key(
            t,
            (1.10, 265),
            (1.27, 234),
            (1.48, 228),
            (1.68, 245),
            (1.92, 252),
            (2.2, 249),
        )
        cy = key(
            t,
            (1.10, 115.5),
            (1.37, 101),
            (1.48, 105),
            (1.68, 135),
            (1.84, 112),
            (2.05, 128),
            (2.25, 127),
        )
        bx = cx - 60 * k * sy * sin(rot)
        by = cy + 60 * k * sy * cos(rot)
        x = cx + k * (54 * cos(rot) + 14 * sy * sin(rot))
        y = cy + k * (54 * sin(rot) - 14 * sy * cos(rot))
    kick = key(
        t,
        (1.11, 0),
        (1.39, 38),
        (1.57, -26),
        (1.73, 29),
        (1.86, -13),
        (2.03, 20),
        (2.23, -3),
        (2.44, 11),
    )
    wing = 26 * strain + key(
        t, (1.13, 0), (1.32, 56), (1.6, -7), (1.72, 24), (1.94, 0), (2.2, 11)
    )
    art = bird(
        bx,
        by,
        k,
        a,
        wing,
        0.39 < t < 0.52 or 0.84 < t < 1.23 or 1.59 < t < 2.16 or 2.64 < t < 2.76,
        (8 * strain + kick, -10 * strain - kick),
        squish=sy,
        fold=key(t, (1.3, 1), (1.4, 0.74), (1.47, 0.74), (1.56, 1)),
    )
    bottom, contact = footprint(art)
    height = max(0, 177 - bottom)
    if t < 1.16:
        height = 0
    if t >= 1.55:
        height *= 1 - ease(t, 1.55, 1.64)
        height += max(0, 1 - ((t - 1.835) / 0.175) ** 2) * 15
    shift = 177 - height - bottom
    y += shift * ease(t, 1.10, 1.19)
    art = at(0, shift, art)
    center = bx + 60 * k * sy * sin(rot)
    pa = key(t, (1.20, 0), (1.42, -46), (1.62, -168), (1.9, -143), (2.2, -154))
    ex = x + 13 * cos(radians(pa))
    ey = y + 13 * sin(radians(pa))
    slack = key(t, (1.28, 0), (1.67, 1), (1.85, 0.78), (2.03, 1), (2.24, 0.94))
    s = shadow(69, 61) + cast(center, contact, height, 26 - 6 * ease(t, 1.3, 1.6))
    wire = f"M82 157C82 193 {120 + 53 * slack} {190 - 19 * slack} {146 - 6 * slack} {190 + 6 * slack}C{167 - 52 * slack} {190 + 23 * slack} {181 - 85 * slack} {190 - 25 * slack} {205 - 63 * slack} {190 - 7 * slack}C{275 - 90 * slack} {190 + 10 * slack} {ex + 13 + 28 * slack} 196 {ex} {ey}"
    s += p(wire, w=8) + p(wire, w=3, c=mint)
    s += at(
        14,
        79,
        rack(0, 82, on=t < 1.29) + rack(0, 41, on=t < 1.23) + rack(0, 0, on=t < 1.17),
        0,
        0.78,
    )
    s += r(344, 54, 43, 84, "#A7C6B9", 8) + r(337, 54, 43, 84, "#FFFFFF", 8)
    s += g(
        "translate(358 93) scale(.71 1)",
        dot(0, 0, 21, "#E1EBE5", 4) + dot(-4, -6, 3.8, ink) + dot(-4, 6, 3.8, ink),
    )
    s += dot(358, 64, 2, ink) + dot(358, 128, 2, ink)
    s += art
    prong = min(43, 355 - x)
    s += at(
        x,
        y,
        p(f"M24 -6H{prong}M24 6H{prong}", w=5)
        + r(0, -13, 27, 26, orange, 5)
        + p("M17 -6V6", w=3),
        pa,
    )
    s += rays(313, 65, 0.85 * pop(t, 1.16) * (1 - ease(t, 1.54, 1.7)), -27)
    for xx, yy, ang, size in [
        (145, 39, -20, 0.82),
        (191, 30, 18, 0.56),
        (315, 48, 8, 0.68),
    ]:
        s += at(
            xx,
            yy,
            p("M0 -15 4 -5 16 -4 7 3 10 15 0 8 -11 14 -7 2 -16 -6 -4 -6Z", gold, 3),
            ang + 90 * ease(t, 1.67, 2.4),
            max(0.001, size * pop(t, 1.66)),
        )
    return s


def export(code, scene):
    out = (
        Path(__file__).resolve().parents[1] / "apps/web/public/brand" / f"werkli-{code}"
    )
    images = []
    durations = [33, 34, 33] * 28 + [34]
    for i in range(len(durations)):
        svg = f'<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="960" viewBox="0 -22 400 240" stroke-linecap="round" stroke-linejoin="round">{scene(i / 30)}</svg>'
        images.append(
            Image.frombytes(
                "RGBa", (1000, 600), render(svg, 1000, 600), "raw", "BGRa"
            ).convert("RGBA")
        )
    out.with_suffix(".svg").write_text(svg + "\n")
    images[0].save(
        out.with_suffix(".webp"),
        save_all=True,
        append_images=images[1:],
        duration=durations,
        loop=1,
        lossless=True,
        method=5,
    )


if __name__ == "__main__":
    export(404, getaway)
    export(500, unplug)
