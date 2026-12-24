"""Turns the downloaded DualSense model (see LICENSE.txt) into the files that the window loads.

python convert.py <folder with scene.gltf>

It was run once; the results are kept next to this script. It cuts the model into the parts
that move, turns it to face the player, and packs its textures. Needs numpy, scipy and pillow.
"""
import json, struct, sys
import numpy as np
from PIL import Image
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

FROM, SIZE = sys.argv[1].rstrip('/') + '/', 2.5  # 15 cm wide, close to the other looks
SCALE = 3200  # as in src/shapes.js
SHIFT = np.array([0.0, 0.2, -0.3])
gltf, raw = json.load(open(FROM + 'scene.gltf')), open(FROM + 'scene.bin', 'rb').read()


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
        yield gltf['meshes'][node['mesh']]['primitives'][0], turn
    for child in node.get('children', []):
        yield from meshes(child, turn)


def pieces(points, corners):
    """Which loose piece each triangle belongs to."""
    _, same = np.unique(np.round(points, 4), axis=0, return_inverse=True)
    t = same.ravel()[corners]
    edges, n = np.concatenate([t[:, :2], t[:, 1:]]), same.max() + 1
    return connected_components(coo_matrix((np.ones(len(edges)), edges.T), shape=(n, n)), directed=False)[1][t[:, 0]]


# The middle of each control, seen from the front.
SPOTS = {
    'left': (-2.13, -0.25), 'down': (-1.85, 0.03), 'up': (-1.85, -0.53), 'right': (-1.575, -0.25),
    'x': (1.41, -0.25), 'a': (1.85, 0.185), 'y': (1.85, -0.685), 'b': (2.285, -0.25),
    'view': (-1.39, -0.9), 'menu': (1.39, -0.9), 'ls': (-0.91, 0.54), 'rs': (0.91, 0.54),
    'lb': (-1.8, -1.12), 'rb': (1.8, -1.12), 'lt': (-1.77, -0.93), 'rt': (1.77, -0.93),
}


def part(points, clear):
    low, high = points.min(0), points.max(0)
    x, up, y = (low + high) / 2
    if len(points) > 5000 or high[0] - low[0] > 2:
        return 'touchpad' if low[1] > 0.4 else 'body'
    if up > 0.3 and abs(x) < 0.15:
        return 'home' if y < 0.7 else 'body'
    near = {k: np.hypot(x - a, y - b) for k, (a, b) in SPOTS.items() if (k in ('lb', 'rb', 'lt', 'rt')) == (up < 0.3)}
    name = min(near, key=near.get)
    if near[name] > 0.12:
        return 'body'
    # The symbols lie deep inside the clear buttons. On the real one they are close to the top.
    if high[1] - low[1] < 0.02:
        points[:, 1] += 0.045 if x < 0 else 0.075
    return name + '-clear' if clear else name


parts = {}
for primitive, turn in meshes():
    a = primitive['attributes']
    points, normals = (read(a[k]) for k in ('POSITION', 'NORMAL'))
    points = points @ turn[:3, :3].T + turn[:3, 3]
    normals = normals @ turn[:3, :3].T
    normals = normals / np.linalg.norm(normals, axis=1, keepdims=True)
    corners = read(primitive['indices']).reshape(-1, 3).astype(int)
    clear = 'baseColorTexture' not in gltf['materials'][primitive['material']]['pbrMetallicRoughness']
    piece = pieces(points, corners)
    for c in np.unique(piece):
        used, index = np.unique(corners[piece == c], return_inverse=True)
        p = points[used].copy()
        name = part(p, clear)
        # Up becomes toward the player.
        face = lambda v: np.stack([v[:, 0], -v[:, 2], v[:, 1]], 1)
        parts.setdefault(name, []).append((face(p) * SIZE + SHIFT, face(normals[used]), read(a['TEXCOORD_0'])[used], index.reshape(-1, 3)))

names, out = sorted(parts), b''
for name in names:
    group, start = parts[name], 0
    index = []
    for p, _, _, i in group:
        index.append(i + start)
        start += len(p)
    p, n, uv = (np.concatenate([g[k] for g in group]) for k in range(3))
    index = np.concatenate(index)
    print(f'{name:14} {len(index):6} triangles', p.min(0).round(2), p.max(0).round(2))
    out += struct.pack('<II', len(p), index.size) + np.round(p * SCALE).astype('<i2').tobytes() + np.round(n * 32767).astype('<i2').tobytes()
    out += np.round(np.clip(uv, 0, 1) * 65535).astype('<u2').tobytes() + index.astype('<u4').tobytes()
open('dualsense.bin', 'wb').write(out)
print(names)

picture = lambda name: Image.open(f'{FROM}textures/dualsense_{name}.png').convert('RGB').resize((2048, 2048), Image.LANCZOS)
picture('baseColor').save('color.webp', quality=88, method=6)
picture('normal').save('normal.webp', quality=88, method=6)
# Red: where the light strip is. Green: roughness.
strip, rough = np.asarray(picture('emissive')).max(2), np.asarray(picture('metallicRoughness'))[:, :, 1]
Image.fromarray(np.dstack([strip, rough, np.zeros_like(rough)])).save('finish.webp', quality=88, method=6)
