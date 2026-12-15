# -*- coding: utf-8 -*-
"""
build_qingming_demo.py —— 程序化生成《汴河街市》结构化测试场景
济宁米多信息科技有限公司 · 创世 Genesis 资产链路测试件

用途
  本机没有公开可下载的「清明上河图」Blender 工程文件（GPT-6.3 那套是博主私有，
  未公开分发）。本脚本用纯几何程序化生成一个**结构等价**的宋代街市场景：
  一条汴河 + 一座虹桥 + 两岸铺面/茶棚/货船/柳树/摊位/招牌/城门，共约 50 个
  独立物件，每件都有真实世界坐标。

  它验证的是**管线**（拆件 → 坐标随件带走 → 导入自动对位），不是美术效果。
  美术资产等 AI 出的工程文件到位后，用同一个 export_parts.py 导出即可。

用法
  blender --background --python build_qingming_demo.py -- --out qingming_demo.blend

坐标约定（非常重要）
  Blender 是 Z 轴向上；glTF/Three.js 是 Y 轴向上。
  导出时（export_parts.py）按 gl_x = bl_x, gl_y = bl_z, gl_z = -bl_y 转换。
  本脚本只负责摆好 Blender 世界坐标，不做任何转换。
"""
import bpy
import sys
import math
import random
from mathutils import Vector

random.seed(20261213)


def parse_args():
    argv = sys.argv
    args = argv[argv.index('--') + 1:] if '--' in argv else []
    out = 'qingming_demo.blend'
    for i, a in enumerate(args):
        if a == '--out' and i + 1 < len(args):
            out = args[i + 1]
    return out


# ---------------------------------------------------------------- 清理场景
def reset_scene():
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    for block in (bpy.data.meshes, bpy.data.materials, bpy.data.collections):
        for item in list(block):
            if item.users == 0:
                block.remove(item)


# ---------------------------------------------------------------- 材质
MATS = {}


def mat(name, rgb, rough=0.85, metal=0.0):
    if name in MATS:
        return MATS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = next((n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    if bsdf:
        bsdf.inputs['Base Color'].default_value = (rgb[0], rgb[1], rgb[2], 1.0)
        if 'Roughness' in bsdf.inputs:
            bsdf.inputs['Roughness'].default_value = rough
        if 'Metallic' in bsdf.inputs:
            bsdf.inputs['Metallic'].default_value = metal
    m.diffuse_color = (rgb[0], rgb[1], rgb[2], 1.0)
    MATS[name] = m
    return m


def init_mats():
    mat('earth', (0.30, 0.25, 0.16))     # 土路/地面
    mat('wood', (0.20, 0.12, 0.07))      # 木构
    mat('tile', (0.13, 0.13, 0.14))      # 瓦顶
    mat('water', (0.09, 0.20, 0.23), rough=0.15, metal=0.1)   # 河水
    mat('leaf', (0.13, 0.26, 0.09))      # 柳叶
    mat('cloth', (0.42, 0.34, 0.18))     # 布棚
    mat('stone', (0.26, 0.26, 0.25))     # 石构件
    mat('lamp', (0.55, 0.22, 0.10))      # 灯笼


# ---------------------------------------------------------------- 基础形体
def prim(kind, **kw):
    getattr(bpy.ops.mesh, 'primitive_%s_add' % kind)(**kw)
    return bpy.context.active_object


def box(sx, sy, sz, at, m):
    o = prim('cube', size=1, location=at)
    o.scale = (sx, sy, sz)
    o.data.materials.append(m)
    return o


def cyl(r, h, at, m, verts=10):
    o = prim('cylinder', vertices=verts, radius=r, depth=h, location=at)
    o.data.materials.append(m)
    return o


def cone(r1, r2, h, at, m, verts=10):
    o = prim('cone', vertices=verts, radius1=r1, radius2=r2, depth=h, location=at)
    o.data.materials.append(m)
    return o


def sphere(r, at, m, seg=10, ring=6):
    o = prim('uv_sphere', segments=seg, ring_count=ring, radius=r, location=at)
    o.data.materials.append(m)
    return o


def as_part(name, cn_name, objs, collision=True):
    """把若干基础形体合并成一个独立物件，轴心归到底部中心，返回 object。"""
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    obj = bpy.context.active_object
    obj.name = name
    obj.data.name = name

    # 轴心 → 世界包围盒底面中心
    corners = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    cx = sum(c.x for c in corners) / 8.0
    cy = sum(c.y for c in corners) / 8.0
    cz = min(c.z for c in corners)
    bpy.context.scene.cursor.location = (cx, cy, cz)
    bpy.ops.object.origin_set(type='ORIGIN_CURSOR')
    obj.location = (cx, cy, cz)

    obj['cn_name'] = cn_name
    obj['collision'] = bool(collision)
    return obj


# ---------------------------------------------------------------- 各类物件（在局部原点建造）
def make_shop(idx, w=4.0, d=3.6, h=3.0):
    objs = [
        box(w, d, h, (0, 0, h / 2), MATS['wood']),
        box(w * 1.12, d * 1.16, 0.22, (0, 0, h + 0.11), MATS['tile']),
        cone(0.0, w * 0.78, 0.9, (0, 0, h + 0.65), MATS['tile'], verts=4),
        # 门面立柱
        cyl(0.09, h, (-w / 2 + 0.25, -d / 2, h / 2), MATS['wood'], verts=6),
        cyl(0.09, h, (w / 2 - 0.25, -d / 2, h / 2), MATS['wood'], verts=6),
    ]
    return as_part('shop_%02d' % idx, '铺面-%02d' % idx, objs, True)


def make_stall(idx):
    objs = [
        box(2.0, 1.4, 0.75, (0, 0, 0.375), MATS['wood']),
        box(2.5, 1.9, 0.08, (0, 0, 2.05), MATS['cloth']),
        cyl(0.05, 2.0, (-0.95, -0.6, 1.0), MATS['wood'], verts=6),
        cyl(0.05, 2.0, (0.95, -0.6, 1.0), MATS['wood'], verts=6),
        cyl(0.05, 2.0, (-0.95, 0.6, 1.0), MATS['wood'], verts=6),
        cyl(0.05, 2.0, (0.95, 0.6, 1.0), MATS['wood'], verts=6),
    ]
    return as_part('stall_%02d' % idx, '摊位-%02d' % idx, objs, True)


def make_teahouse(idx):
    objs = [
        box(5.0, 4.2, 0.15, (0, 0, 0.075), MATS['wood']),
        box(5.0, 4.2, 0.10, (0, 0, 2.9), MATS['cloth']),
        cyl(0.11, 2.9, (-2.3, -1.9, 1.45), MATS['wood'], verts=6),
        cyl(0.11, 2.9, (2.3, -1.9, 1.45), MATS['wood'], verts=6),
        cyl(0.11, 2.9, (-2.3, 1.9, 1.45), MATS['wood'], verts=6),
        cyl(0.11, 2.9, (2.3, 1.9, 1.45), MATS['wood'], verts=6),
        cone(0.0, 3.3, 1.1, (0, 0, 3.5), MATS['tile'], verts=4),
    ]
    return as_part('teahouse_%02d' % idx, '茶棚-%02d' % idx, objs, True)


def make_willow(idx):
    h = random.uniform(4.0, 6.2)
    objs = [
        cyl(0.16, h, (0, 0, h / 2), MATS['wood'], verts=8),
        sphere(1.35, (0, 0, h + 0.35), MATS['leaf']),
        sphere(0.95, (0.85, 0.3, h - 0.25), MATS['leaf']),
        sphere(0.85, (-0.75, -0.35, h - 0.55), MATS['leaf']),
    ]
    return as_part('willow_%02d' % idx, '柳树-%02d' % idx, objs, False)


def make_boat(idx, w=7.0):
    objs = [
        box(w, 1.9, 0.85, (0, 0, 0.1), MATS['wood']),
        box(w * 0.55, 1.3, 1.1, (-w * 0.15, 0, 1.1), MATS['wood']),
        cone(0.0, 1.5, 0.7, (-w * 0.15, 0, 2.0), MATS['cloth'], verts=4),
        cyl(0.08, 5.0, (w * 0.32, 0, 2.4), MATS['wood'], verts=6),
    ]
    return as_part('boat_%02d' % idx, '货船-%02d' % idx, objs, True)


def make_lantern(idx):
    objs = [
        cyl(0.08, 3.2, (0, 0, 1.6), MATS['wood'], verts=6),
        sphere(0.28, (0, 0, 3.4), MATS['lamp'], seg=10, ring=6),
    ]
    return as_part('lantern_%02d' % idx, '灯笼柱-%02d' % idx, objs, False)


def make_sign(idx):
    objs = [
        box(0.12, 0.12, 2.6, (0, 0, 1.3), MATS['wood']),
        box(0.08, 0.75, 1.15, (0, 0, 2.0), MATS['cloth']),
    ]
    return as_part('sign_%02d' % idx, '招牌-%02d' % idx, objs, False)


def make_bridge():
    """虹桥：拱形桥面 + 栏杆 + 桥墩（按拱线切段，段长与倾角按切线计算）"""
    objs = []
    span = 22.0
    rise = 3.4
    segs = 12
    width = 5.0

    def z_of(y):
        u = (y + span / 2.0) / span
        return rise * math.sin(math.pi * u)

    def seg_geom(i):
        y0 = -span / 2 + span * i / segs
        y1 = -span / 2 + span * (i + 1) / segs
        z0, z1 = z_of(y0), z_of(y1)
        dy, dz = y1 - y0, z1 - z0
        return y0, y1, (y0 + y1) / 2, (z0 + z1) / 2, math.hypot(dy, dz) * 1.03, math.atan2(dz, dy)

    for i in range(segs):
        y0, y1, ym, zm, L, ang = seg_geom(i)
        seg = box(width, L, 0.30, (0, ym, zm), MATS['stone'])
        seg.rotation_euler = (ang, 0, 0)
        objs.append(seg)
        for side in (-1, 1):
            objs.append(box(0.10, 0.10, 0.95, (side * (width / 2 - 0.12), ym, zm + 0.55), MATS['wood']))
            rail = box(0.07, L, 0.07, (side * (width / 2 - 0.12), ym, zm + 1.0), MATS['wood'])
            rail.rotation_euler = (ang, 0, 0)
            objs.append(rail)

    for side in (-1, 1):
        objs.append(box(3.4, 1.1, 3.0, (side * 1.7, 0, -1.0), MATS['stone']))
    return as_part('bridge_hongqiao', '虹桥', objs, True)


def make_city_gate():
    objs = [
        box(9.0, 5.0, 5.5, (0, 0, 2.75), MATS['stone']),
        box(3.6, 5.4, 3.4, (0, 0, 1.7), MATS['wood']),
        box(9.8, 5.8, 0.3, (0, 0, 5.65), MATS['tile']),
        cone(0.0, 6.2, 1.6, (0, 0, 6.6), MATS['tile'], verts=4),
    ]
    return as_part('city_gate', '城门', objs, True)


# ---------------------------------------------------------------- 组装场景
def build():
    reset_scene()
    init_mats()
    parts = []

    # 地面与河面
    parts.append(as_part('ground_north', '北岸地面',
                         [box(130, 44, 0.6, (0, 30, -0.3), MATS['earth'])], True))
    parts.append(as_part('ground_south', '南岸地面',
                         [box(130, 44, 0.6, (0, -30, -0.3), MATS['earth'])], True))
    parts.append(as_part('river_water', '汴河水面',
                         [box(130, 16, 0.4, (0, 0, -0.55), MATS['water'])], False))

    parts.append(make_bridge())
    parts.append(make_city_gate())

    # 两岸铺面：x = ±12/±26/±40/±54，南北各 4 间 → 16 间
    idx = 0
    for side, y in (('n', 13.5), ('s', -13.5)):
        for x in (-54, -40, -26, -12, 12, 26, 40, 54):
            idx += 1
            obj = make_shop(idx, w=random.uniform(3.6, 5.2))
            obj.location = (x, y + random.uniform(-1.2, 1.2), 0.0)
            if side == 's':
                obj.rotation_euler[2] = math.pi      # 南岸门面朝北
            parts.append(obj)

    # 茶棚（桥头两侧）
    for i, (x, y) in enumerate([(-9, 17), (9, 17), (-9, -17), (9, -17)], start=1):
        obj = make_teahouse(i)
        obj.location = (x, y, 0)
        parts.append(obj)

    # 摊位（沿河两岸靠近桥）
    for i in range(1, 9):
        obj = make_stall(i)
        side = 1 if i % 2 else -1
        obj.location = (-34 + (i - 1) * 9.5, side * 9.6, 0)
        obj.rotation_euler[2] = 0.0 if side > 0 else math.pi
        parts.append(obj)

    # 货船（河面）
    for i in range(1, 4):
        obj = make_boat(i, w=random.uniform(6.0, 8.5))
        obj.location = (-38 + (i - 1) * 30, random.uniform(-3.5, 3.5), -0.35)
        obj.rotation_euler[2] = random.uniform(-0.15, 0.15)
        parts.append(obj)

    # 柳树（两岸河边）
    for i in range(1, 11):
        obj = make_willow(i)
        side = 1 if i % 2 else -1
        obj.location = (-58 + (i - 1) * 12.0, side * 8.2, 0)
        parts.append(obj)

    # 灯笼柱
    for i in range(1, 9):
        obj = make_lantern(i)
        side = 1 if i % 2 else -1
        obj.location = (-46 + (i - 1) * 13.0, side * 10.4, 0)
        parts.append(obj)

    # 招牌（贴铺面门口）
    for i in range(1, 9):
        obj = make_sign(i)
        side = 1 if i % 2 else -1
        obj.location = (-48 + (i - 1) * 13.5, side * 11.0, 0)
        parts.append(obj)

    # 归入集合
    coll = bpy.data.collections.new('qingming')
    bpy.context.scene.collection.children.link(coll)
    for o in parts:
        for c in list(o.users_collection):
            c.objects.unlink(o)
        coll.objects.link(o)

    tris = 0
    for o in parts:
        o.data.calc_loop_triangles()
        tris += len(o.data.loop_triangles)

    print('[build] 物件数=%d  三角面总数=%d' % (len(parts), tris))
    return len(parts), tris


def main():
    out = parse_args()
    n, tris = build()
    bpy.ops.wm.save_as_mainfile(filepath=out)
    print('[build] 已保存: %s' % out)
    print('[build] 汇总: %d 件 / %d 面' % (n, tris))


if __name__ == '__main__':
    main()
