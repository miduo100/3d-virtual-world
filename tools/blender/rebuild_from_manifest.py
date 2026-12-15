# -*- coding: utf-8 -*-
"""
rebuild_from_manifest.py —— 反向验证：按 manifest 把拆出来的 GLB 重新摆成一个场景
用来证明「拆件 + 坐标带走」没走形。摆出来的样子应该和原场景一致。

用法:
  blender --background --python rebuild_from_manifest.py -- \
      --manifest parts/manifest.json --glb-dir parts/glb --out preview.png

坐标回投（glTF Y-up → Blender Z-up）是导出转换的逆运算：
  bl_x = gl_x ,  bl_y = -gl_z ,  bl_z = gl_y
"""
import bpy
import sys
import os
import json
import math
from mathutils import Vector


def parse_args():
    argv = sys.argv
    args = argv[argv.index('--') + 1:] if '--' in argv else []
    o = {'manifest': None, 'glb_dir': None, 'out': 'rebuild.png', 'samples': 24,
         'inside': False, 'eye': 1.7}
    for i, a in enumerate(args):
        if a == '--manifest' and i + 1 < len(args):
            o['manifest'] = args[i + 1]
        elif a == '--glb-dir' and i + 1 < len(args):
            o['glb_dir'] = args[i + 1]
        elif a == '--out' and i + 1 < len(args):
            o['out'] = args[i + 1]
        elif a == '--samples' and i + 1 < len(args):
            o['samples'] = int(args[i + 1])
        elif a == '--eye' and i + 1 < len(args):
            o['eye'] = float(args[i + 1])
        elif a == '--inside':
            o['inside'] = True
    return o


def clear_scene():
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)


def main():
    a = parse_args()
    m = json.load(open(a['manifest'], encoding='utf-8'))
    objs = m['objects']
    clear_scene()

    ok = 0
    miss = []
    for it in objs:
        p = os.path.join(a['glb_dir'], it['file'])
        if not os.path.exists(p):
            miss.append(it['file'])
            continue
        try:
            bpy.ops.import_scene.gltf(filepath=p)
        except Exception as e:
            miss.append(it['file'] + ' (' + str(e)[:40] + ')')
            continue
        for o in bpy.context.selected_objects:
            if o.parent is not None:
                continue
            gx, gy, gz = it['pos']
            s = it.get('scale', 1.0)
            o.location = (gx, -gz, gy)
            o.scale = (s, s, s)
        ok += 1

    print('[rebuild] 导入 %d / %d 件，缺失 %d' % (ok, len(objs), len(miss)))
    if miss:
        print('[rebuild] 缺失示例:', miss[:5])

    # 场景包围盒
    mn = Vector((1e9, 1e9, 1e9))
    mx = Vector((-1e9, -1e9, -1e9))
    for o in bpy.context.scene.objects:
        if o.type != 'MESH':
            continue
        for c in o.bound_box:
            w = o.matrix_world @ Vector(c)
            for i in range(3):
                mn[i] = min(mn[i], w[i])
                mx[i] = max(mx[i], w[i])
    print('[rebuild] 场景范围 X %.1f..%.1f  Y %.1f..%.1f  Z %.1f..%.1f'
          % (mn.x, mx.x, mn.y, mx.y, mn.z, mx.z))

    # 相机对准场景中心
    center = (mn + mx) / 2.0
    size = max((mx - mn).length, 1.0)
    target = bpy.data.objects.new('aim', None)
    bpy.context.scene.collection.objects.link(target)
    target.location = center

    cam_data = bpy.data.cameras.new('cam')
    cam = bpy.data.objects.new('cam', cam_data)
    bpy.context.scene.collection.objects.link(cam)
    if a['inside']:
        # 室内视角：沿长轴方向站在房间一端，人眼高度看向另一端
        cam_data.lens = 20
        sx, sy = (mx.x - mn.x), (mx.y - mn.y)
        if sy >= sx:
            cam.location = Vector((center.x - sx * 0.06, mn.y + sy * 0.06, mn.z + a['eye']))
            target.location = Vector((center.x + sx * 0.10, mn.y + sy * 0.95, mn.z + a['eye'] * 0.8))
        else:
            cam.location = Vector((mn.x + sx * 0.06, center.y + sy * 0.06, mn.z + a['eye']))
            target.location = Vector((mn.x + sx * 0.95, center.y - sy * 0.10, mn.z + a['eye'] * 0.8))
    else:
        cam_data.lens = 35
        cam.location = center + Vector((size * 0.62, -size * 0.72, size * 0.42))
    c = cam.constraints.new(type='TRACK_TO')
    c.target = target
    c.track_axis = 'TRACK_NEGATIVE_Z'
    c.up_axis = 'UP_Y'
    bpy.context.scene.camera = cam

    world = bpy.data.worlds.new('w')
    world.use_nodes = True
    bg = next((n for n in world.node_tree.nodes if n.type == 'BACKGROUND'), None)
    if bg:
        bg.inputs[0].default_value = (0.62, 0.72, 0.86, 1)
        bg.inputs[1].default_value = 1.8
    bpy.context.scene.world = world

    sun_data = bpy.data.lights.new('sun', type='SUN')
    sun_data.energy = 3.5
    sun_data.angle = math.radians(4)
    sun = bpy.data.objects.new('sun', sun_data)
    bpy.context.scene.collection.objects.link(sun)
    sun.location = center + Vector((size * 0.5, -size * 0.3, size * 0.9))
    sc = sun.constraints.new(type='TRACK_TO')
    sc.target = target
    sc.track_axis = 'TRACK_NEGATIVE_Z'
    sc.up_axis = 'UP_Y'

    if a['inside']:
        # 室内补光：吸顶面光，模拟实际世界的环境光
        sx, sy, sz = (mx.x - mn.x), (mx.y - mn.y), (mx.z - mn.z)
        for fx, fy in ((0.30, 0.30), (0.72, 0.35), (0.35, 0.78), (0.72, 0.75)):
            ld = bpy.data.lights.new('area_%.2f_%.2f' % (fx, fy), type='AREA')
            ld.shape = 'RECTANGLE'
            ld.size = max(sx, sy) * 0.32
            ld.size_y = max(sx, sy) * 0.32
            ld.energy = 220.0 * max(1.0, (sx * sy)) * 0.12
            lo = bpy.data.objects.new(ld.name, ld)
            bpy.context.scene.collection.objects.link(lo)
            lo.location = (mn.x + sx * fx, mn.y + sy * fy, mn.z + sz * 0.82)
            lc = lo.constraints.new(type='TRACK_TO')
            lc.target = target
            lc.track_axis = 'TRACK_NEGATIVE_Z'
            lc.up_axis = 'UP_Y'
        if bg:
            bg.inputs[1].default_value = 2.6

    scn = bpy.context.scene
    scn.render.engine = 'CYCLES'
    scn.cycles.device = 'CPU'
    scn.cycles.samples = a['samples']
    scn.cycles.use_denoising = True
    scn.render.resolution_x = 1280
    scn.render.resolution_y = 720
    scn.render.image_settings.file_format = 'PNG'
    scn.render.filepath = a['out']
    print('[rebuild] 渲染 → %s' % a['out'])
    bpy.ops.render.render(write_still=True)
    print('[rebuild] 完成')


if __name__ == '__main__':
    main()
