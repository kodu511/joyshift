"""Turns the downloaded Xbox Elite controller (see LICENSE.txt) into the standard Xbox Series X|S one.

python convert.py <folder with scene.gltf>

It was run once; the results are kept next to this script. The Elite has the same body, so what differs
is changed here: the paddles and trigger switches go, the front becomes one smooth plate, the D-pad is made
new, and the Share button takes the place of the profile button. Sizes are in centimeters. Needs numpy,
scipy and pillow.
"""
import json, struct, sys
import numpy as np
from PIL import Image
from scipy.interpolate import LinearNDInterpolator
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import Delaunay, cKDTree

FROM = sys.argv[1].rstrip('/') + '/'
SCALE = 3200  # as in src/shapes.js
SIZE = 1.0283
TURN = 0.4  # turns the face toward the player
SHIFT = np.array([0.0, 0.95, -1.45])
gltf, raw = json.load(open(FROM + 'scene.gltf')), open(FROM + 'scene.bin', 'rb').read()
face = np.array([[1, 0, 0], [0, np.cos(TURN), -np.sin(TURN)], [0, np.sin(TURN), np.cos(TURN)]])


def read(i):
    a = gltf['accessors'][i]
    v, n = gltf['bufferViews'][a['bufferView']], {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3}[a['type']]
    kind = np.dtype({5126: '<f4', 5125: '<u4', 5123: '<u2'}[a['componentType']])
    size = kind.itemsize * n
    step, start = v.get('byteStride', size), v.get('byteOffset', 0) + a.get('byteOffset', 0)
    at = start + np.arange(a['count'])[:, None] * step + np.arange(size)
    return np.frombuffer(np.frombuffer(raw, np.uint8)[at].tobytes(), kind).reshape(-1, n)


def meshes(i=0, turn=np.eye(4)):
    node = gltf['nodes'][i]
    if 'matrix' in node:
        turn = turn @ np.array(node['matrix']).reshape(4, 4).T
    if 'mesh' in node:
        yield node['name'].split('_')[0], gltf['meshes'][node['mesh']]['primitives'][0], turn
    for child in node.get('children', []):
        yield from meshes(child, turn)


unit = lambda v: v / (np.linalg.norm(v, axis=-1, keepdims=True) + 1e-12)
smooth = lambda a, b, v: (lambda t: t * t * (3 - 2 * t))(np.clip((v - a) / (b - a), 0, 1))


def weld(points, corners):
    _, first, same = np.unique(np.round(points, 5), axis=0, return_index=True, return_inverse=True)
    t = same.ravel()[corners]
    return points[first], t[(t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 0] != t[:, 2])]


def loose(t):
    edges, n = np.concatenate([t[:, :2], t[:, 1:]]), t.max() + 1
    return connected_components(coo_matrix((np.ones(len(edges)), edges.T), shape=(n, n)), directed=False)[1][t[:, 0]]


def shade(v, t, crease=38):
    """Normals for welded points. Where two sides meet at more than `crease` degrees, the edge stays sharp."""
    big = np.cross(v[t[:, 1]] - v[t[:, 0]], v[t[:, 2]] - v[t[:, 0]])
    flat = unit(big)
    corner, side = t.ravel(), np.repeat(np.arange(len(t)), 3)
    order = np.argsort(corner, kind='stable')
    starts = np.searchsorted(corner[order], np.arange(len(v) + 1))
    normal, limit = np.zeros((len(corner), 3)), np.cos(np.radians(crease))
    for i in range(len(v)):
        c = order[starts[i]:starts[i + 1]]
        if len(c):
            f = side[c]
            normal[c] = ((flat[f] @ flat[f].T > limit)[:, :, None] * big[f][None]).sum(1)
    every = np.concatenate([v[corner], np.round(unit(normal), 3)], 1)
    kept, index = np.unique(every, axis=0, return_inverse=True)
    return kept[:, :3], unit(kept[:, 3:]), index.reshape(-1, 3)


def cut(v, t, which):
    used, index = np.unique(t[which], return_inverse=True)
    return v[used].copy(), index.reshape(-1, 3)


def rims(t):
    """The points on open edges."""
    e = np.sort(np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]]), 1)
    e, n = np.unique(e, axis=0, return_counts=True)
    return np.unique(e[n == 1])


# Every piece of the Elite, by the name of its mesh and its number of triangles.
found = {}
for name, primitive, turn in meshes():
    a = primitive['attributes']
    points = (read(a['POSITION']) @ turn[:3, :3].T + turn[:3, 3]) @ face.T * SIZE + SHIFT
    normals = unit(read(a['NORMAL']) @ np.linalg.inv(turn[:3, :3]) @ face.T)
    corners = read(primitive['indices']).reshape(-1, 3).astype(int)
    _, same = np.unique(np.round(points, 5), axis=0, return_inverse=True)
    piece = loose(same.ravel()[corners])
    for c in np.unique(piece):
        used, index = np.unique(corners[piece == c], return_inverse=True)
        found.setdefault(name, []).append((points[used], normals[used], index.reshape(-1, 3)))
parts = {}
put = lambda name, *shape: parts.setdefault(name, []).append(shape)
middle = lambda p: (p.min(0) + p.max(0)) / 2

# ---- The shell -----------------------------------------------------------------------------------
shell = {}
for p, _, i in found['Circle.011']:
    v, t = weld(p, i)
    c = loose(t)
    for k in np.unique(c):
        q, s = cut(v, t, c == k)
        x = middle(q)[0]
        shell[{20752: 'plate', 14288: 'rear'}.get(len(s), ('front-grip' if len(s) == 4344 else 'rear-grip') + ('-left' if x < 0 else '-right'))] = [q, s]


def lay(points, clean, normals, split, reach=0.4):
    """Moves points onto the smooth surface that runs through the clean points around them."""
    # As many points from the plate as from the grips.
    halves = [np.where(np.arange(len(clean)) < split)[0], np.where(np.arange(len(clean)) >= split)[0]]
    trees, out, up = [cKDTree(clean[h]) for h in halves], points.copy(), np.zeros_like(points)
    for i, p in enumerate(points):
        found = [tree.query(p, 36) for tree in trees]
        d, near = np.concatenate([f[0] for f in found]), np.concatenate([h[f[1]] for h, f in zip(halves, found)])
        w = np.exp(-(d / reach) ** 2)
        if p[1] < -2.4 and 2.2 < abs(p[0]) < 3.2:  # at the bottom edge, look along the edge and not around it
            q = clean - p
            along = q @ [0.93 * np.sign(p[0]), -0.37, 0]
            d = np.sqrt((along / 0.45) ** 2 + ((q ** 2).sum(1) - along ** 2) / 0.1 ** 2)
            near = np.argsort(d)[:60]
            w = np.exp(-d[near] ** 2) + 1e-9
        n = unit((normals[near] * w[:, None]).sum(0))
        x = unit(np.cross(n, [0, 1, 0.1])); y = np.cross(n, x)
        q = clean[near] - p
        a, b, h = q @ x, q @ y, q @ n
        m = np.stack([np.ones_like(a), a, b, a * a, a * b, b * b], 1)
        k = np.linalg.lstsq(m * w[:, None], h * w, rcond=None)[0]
        out[i], up[i] = p + n * k[0], unit(n - k[1] * x - k[2] * y)
    return out, up


def corner_normals(v, t):
    n = np.zeros_like(v)
    big = np.cross(v[t[:, 1]] - v[t[:, 0]], v[t[:, 2]] - v[t[:, 0]])
    for k in range(3):
        np.add.at(n, t[:, k], big)
    return unit(n)


# The Elite's rubber grips meet the plate in a groove. The standard one has a single plate there.
plate = shell['plate']
names = ['plate', 'front-grip-left', 'front-grip-right']
edge = {n: cKDTree(shell[n][0][rims(shell[n][1])]) for n in names}
normal = {n: corner_normals(*shell[n]) for n in names}
gap = {}
for n in names:
    others = [edge[o] for o in names if o != n]
    own, other = edge[n].query(shell[n][0])[0], np.min([o.query(shell[n][0])[0] for o in others], 0)
    gap[n] = np.maximum(own, other)  # small only along the groove, where both edges are close
clean = np.concatenate([shell[n][0][gap[n] > 0.18] for n in names])
clean_up = np.concatenate([normal[n][gap[n] > 0.18] for n in names])
set_up = {}
for n in names:
    v, t = shell[n]
    seam = gap[n] < 0.17
    # The curled edge goes back up, and reaches a little under the other side of the groove.
    near = edge[n].query(v[seam])[0]
    v[seam], up = lay(v[seam] + normal[n][seam] * (0.08 * smooth(0.14, 0.0, near))[:, None], clean, clean_up, (gap['plate'] > 0.18).sum())
    set_up[n] = (v[seam].copy(), up)
print('groove points', {n: int((gap[n] < 0.17).sum()) for n in names})

# The Elite's top panel lies deeper. The standard plate goes straight on to its top edge.
v, t = plate
up = corner_normals(v, t)
front = up[:, 2] > 0.8
flat = LinearNDInterpolator(v[front][:, :2], v[front][:, 2])
across = np.arange(-4.4, 4.41, 0.2)
edge_at = [v[(np.abs(v[:, 0] - s) < 0.11) & (v[:, 2] > -0.6), 1].max() for s in across]
print('top edge', np.round(edge_at, 2))


def straight(x, y):
    """How far forward the plate is, with a rounded top edge."""
    round_off = np.maximum(y - np.interp(x, across, edge_at) + 0.45, 0) / 0.45
    return 0.222 - 0.0045 * x * x - 0.024 * (y - 2.2) - 0.012 * np.maximum(y - 3.0, 0) ** 2 - 0.2 * round_off ** 2


fine = np.stack(np.meshgrid(np.arange(-4, 4.01, 0.05), np.arange(2, 4.61, 0.05)), -1).reshape(-1, 2)
now, r = flat(np.stack([fine[:, 0], np.minimum(fine[:, 1], 4.1)], 1)), np.hypot(fine[:, 0], fine[:, 1] - 3.31)
hole, around = r < 0.75, (r > 0.75) & (r < 1.1) & (fine[:, 1] < 4.0)  # nothing to measure in the big button's hole
sheet = lambda p: np.stack([np.ones(len(p)), p[:, 1], p[:, 0] ** 2, p[:, 1] ** 2], 1)
now[hole] = sheet(fine[hole]) @ np.linalg.lstsq(sheet(fine[around]), now[around], rcond=None)[0]
mask = lambda x, y: smooth(2.1, 2.4, y) * smooth(3.7, 3.1, np.abs(x)) * smooth(1.15, 1.5, np.hypot(x + 4.05, y - 1.83))
lift = LinearNDInterpolator(fine, (straight(*fine.T) - np.nan_to_num(now)) * mask(*fine.T), fill_value=0)
x, y, r = v[:, 0], v[:, 1], np.hypot(v[:, 0], v[:, 1] - 3.31)
top = (up[:, 2] > 0.25) & (v[:, 2] > -0.45) & (r > 0.535)
goal = straight(x, y) - 0.6 * np.maximum(0.6 - r, 0)
v[:, 2] += np.where(top, (goal - v[:, 2]) * mask(x, y), lift(v[:, :2]) * smooth(-1.1, -0.3, v[:, 2]))

even = v[corner_normals(v, t)[:, 2] > 0.8]
even = LinearNDInterpolator(even[:, :2], even[:, 2])


def stretch(p, spot, to, size, near, far):
    """Makes a button, or a hole and the plate around it, larger."""
    d = p[:, :2] - spot
    k = smooth(far, near, np.hypot(*d.T))[:, None]
    move = (d * (np.array(size) - 1) + np.array(to) - spot) * k
    q = p.copy(); q[:, :2] += move
    if near < 1:  # the plate keeps its curve
        q[:, 2] += np.nan_to_num(even(q[:, :2]) - even(p[:, :2]))
    return q


SMALL = {  # middle in the Elite, new middle, how much larger
    'view': ((-1.18, 1.76), (-1.18, 1.76), (1.1, 1.1)), 'menu': ((1.14, 1.76), (1.14, 1.76), (1.1, 1.1)),
    'share': ((-0.025, 0.855), (-0.02, 0.86), (1.44, 1.7)),
}
for spot, to, size in SMALL.values():
    v = stretch(v, np.array(spot), to, size, 0.4, 0.95)
plate[0] = v

for n in names:
    v, t = shell[n]
    p, up, i = shade(v, t)
    # Along the old groove both sides get the normals of the one surface.
    d, near = cKDTree(np.concatenate([set_up[o][0] for o in names])).query(p)
    ups = np.concatenate([set_up[o][1] for o in names])[near]
    up[d < 0.004] = ups[d < 0.004]
    put('front', p, up, i)
for n in ('rear', 'rear-grip-left', 'rear-grip-right'):
    put('rear' if n == 'rear' else 'grips', *shade(*shell[n]))

# Covers for the holes of the trigger switches.
back = [shell[n] for n in ('rear', 'rear-grip-left', 'rear-grip-right')]
points = np.concatenate([v[cKDTree(v[rims(t)]).query(v)[0] > 0.16] for v, t in back])
for side in (-1, 1):
    c = np.array([side * 2.975, 0.3, -2.45])
    near = points[np.linalg.norm(points - c, axis=1) < 0.95]
    n = np.linalg.svd(near - near.mean(0))[2][2]; n = n * -np.sign(n[2])
    a = unit(np.cross(n, [0, 1, 0])); b = np.cross(n, a)
    q = near - c; k = [q @ a, q @ b]
    basis = lambda a, b: np.stack([np.ones_like(a), a, b, a * a, a * b, b * b], 1)
    fit = np.linalg.lstsq(basis(*k), q @ n, rcond=None)[0]
    print('cover', side, 'off by at most', np.abs(basis(*k) @ fit - q @ n).max().round(3))
    r, w = np.meshgrid(np.linspace(0, 1, 9), np.linspace(0, 2 * np.pi, 41)[:-1])
    g, h = (r * np.cos(w) * 0.34).ravel(), (r * np.sin(w) * 0.62).ravel()
    p = c + g[:, None] * a + h[:, None] * b + (basis(g, h) @ fit + 0.006)[:, None] * n
    up = unit(n - (fit[1] + 2 * fit[3] * g + fit[4] * h)[:, None] * a - (fit[2] + 2 * fit[5] * h + fit[4] * g)[:, None] * b)
    i = np.array([[j * 9 + m, (j + 1) % 40 * 9 + m, (j + 1) % 40 * 9 + m + 1] for j in range(40) for m in range(8)] + [[j * 9 + m, (j + 1) % 40 * 9 + m + 1, j * 9 + m + 1] for j in range(40) for m in range(8)])
    if (np.cross(p[i[9, 1]] - p[i[9, 0]], p[i[9, 2]] - p[i[9, 0]]) @ n) < 0:
        i = i[:, ::-1]
    put('rear', p, up, i)

# ---- The controls --------------------------------------------------------------------------------
face_button = lambda p: {(0, 1): 'y', (0, -1): 'a', (-1, 0): 'x', (1, 0): 'b'}[tuple(np.round((middle(p)[:2] - [4.29, 1.75]) / 1.12).astype(int))]
for p, n, i in found['Circle.009']: put(face_button(p) + '-base', p, n, i)
for p, n, i in found['Circle.002']: put(face_button(p) + '-clear', p, n, i)
for name in ('Text', 'Text.001', 'Text.002', 'Text.003'):
    p, n, i = found[name][0]
    put(face_button(p), p, n, i)
for p, n, i in found['Circle.003']:
    name = min(SMALL, key=lambda k: np.hypot(*(middle(p)[:2] - SMALL[k][0])))
    spot, to, size = SMALL[name]
    put(name, stretch(p, np.array(spot), to, size, 2, 3), n, i)
p, n, i = found['Circle.004'][0]
rise = lift(p[:, :2])
print('the big button goes up by', rise.min().round(2), rise.max().round(2))
p = p.copy(); p[:, 2] += rise
q, s = weld(p, i)
put('home', *shade(q, s))
put('ls', *found['Cube.002'][0]); put('rs', *found['Cube.005'][0])
for p, n, i in found['Circle.010']: put('ls-ring' if p[:, 0].mean() < 0 else 'rs-ring', p, n, i)
for p, n, i in found['Cube.003']:
    x, side = middle(p)[0], 'l' if p[:, 0].mean() < 0 else 'r'
    put(side + ('t' if p[:, 2].min() < -3 else 'b') if abs(x) > 2 else 'bridge', p, n, i)
for name in ('Circle.006', 'Circle.007'): put('inside', *found[name][0])

# The D-pad: a dish with a cross that rises out of it.
AT, RADIUS, ARM = np.array([-2.07, -0.88]), 1.2, 0.43


def dish(x, y):
    ax, ay, r = np.abs(x), np.abs(y), np.hypot(x, y)
    a, b = np.maximum(ax, ay), np.minimum(ax, ay)
    arm = 0.235 + 0.24 * np.maximum(a - ARM, 0) - 0.05 * np.maximum(a - ARM, 0) ** 2
    pad = 0.215 + 0.085 * (np.maximum(ax - ARM, 0) + np.maximum(ay - ARM, 0))
    h = pad + (arm - pad) * smooth(ARM + 0.045, ARM - 0.01, b)
    edge = np.maximum(r - (RADIUS - 0.09), 0) / 0.09
    return h - 0.09 * (1 - np.sqrt(np.maximum(1 - edge ** 2, 0)))


half = np.array([0, 0.2, 0.36, ARM - 0.03, ARM - 0.01, ARM + 0.005, ARM + 0.0175, ARM + 0.03, ARM + 0.045, ARM + 0.065, 0.55, 0.7, 0.85, 1.0, 1.1])
lines = np.concatenate([-half[:0:-1], half])
grid = np.stack(np.meshgrid(lines, lines), -1).reshape(-1, 2)
grid = grid[np.hypot(*grid.T) < RADIUS - 0.1]
w = np.linspace(0, 2 * np.pi, 145)[:-1]
# On every ring, more points where the steps of the cross run out.
steps = [np.arcsin(h / RADIUS) for h in half[3:10]]
w = np.unique(np.round(np.concatenate([w] + [q * np.pi / 2 + s * np.array(steps) for q in range(4) for s in (-1, 1)]) % (2 * np.pi), 6))
rings = [RADIUS - 0.09 + 0.09 * np.sin(k) for k in np.linspace(0, np.pi / 2 * 0.97, 7)]
flatp = np.concatenate([grid] + [np.stack([r * np.cos(w), r * np.sin(w)], 1) for r in rings])
top = Delaunay(flatp).simplices
e1, e2 = flatp[top[:, 1]] - flatp[top[:, 0]], flatp[top[:, 2]] - flatp[top[:, 0]]
turned = e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0]
top = np.where((turned < 0)[:, None], top[:, ::-1], top)[np.abs(turned) > 1e-9]
x, y = flatp.T
step = 0.004
slope = np.stack([(dish(x + s * step, y + c * step) - dish(x - s * step, y - c * step)) / (2 * step) for s, c in ((1, 0), (0, 1))], 1)
up = unit(np.concatenate([-slope, np.ones((len(x), 1))], 1))
p = np.stack([x, y, dish(x, y)], 1)
outer = np.arange(len(p) - len(w), len(p))
low = p[outer].copy(); low[:, 2] = -0.5
rim = np.concatenate([p[outer], low]); m = len(w); j = np.arange(m); k = (j + 1) % m
radial = np.stack([np.cos(w), np.sin(w), 0 * w], 1)
skirt = np.concatenate([np.stack([j, j + m, k + m], 1), np.stack([j, k + m, k], 1)])
place = lambda p: p + np.array([*AT, 0])
put('dpad', place(p), up, top); put('dpad', place(rim), np.concatenate([radial, radial]), skirt)
floor = np.concatenate([[[0, 0, -0.3]], np.stack([1.36 * np.cos(w), 1.36 * np.sin(w), -0.3 + 0 * w], 1)])
put('inside', place(floor), np.tile([0.0, 0, 1], (m + 1, 1)), np.stack([0 * j, j + 1, k + 1], 1))

# ---- The file ------------------------------------------------------------------------------------
order, out = sorted(parts), b''
# The standard one's bottom edge is straighter, and rounder where it meets the grips.
for name in ('front', 'grips', 'rear', 'inside'):
    for p, _, _ in parts[name]:
        x = np.abs(p[:, 0])
        p[:, 1] -= (0.09 * np.exp(-((x - 2.68) / 0.45) ** 2) + 0.13 * np.maximum(1 - (x / 2.65) ** 2, 0)) * smooth(-2.0, -2.9, p[:, 1])
for name in order:
    group, start, index = parts[name], 0, []
    for p, _, i in group:
        index.append(i + start)
        start += len(p)
    p, n = (np.concatenate([g[k] for g in group]) for k in range(2))
    p[:, 1] -= 0.6  # the middle of it all
    index = np.concatenate(index)
    print(f'{name:10} {len(p):6} points {len(index):6} triangles', p.min(0).round(2), p.max(0).round(2))
    out += struct.pack('<II', len(p), index.size) + np.round(p * SCALE).astype('<i2').tobytes() + np.round(n * 32767).astype('<i2').tobytes()
    out += b'\0' * (-len(out) % 4) + index.astype('<u4').tobytes()
open('series.bin', 'wb').write(out)
print(len(out), order)
