# -*- coding: utf-8 -*-
"""
inspect_scene.py —— 体检一个 .blend：物件数 / 面数 / 材质 / 贴图 / 程序化节点风险
用法: blender --background <scene.blend> --python inspect_scene.py
"""
import bpy
from collections import Counter


def main():
    scn = bpy.context.scene
    objs = list(scn.objects)
    by_type = Counter(o.type for o in objs)
    meshes = [o for o in objs if o.type == 'MESH']

    tris = {}
    total = 0
    for o in meshes:
        try:
            o.data.calc_loop_triangles()
            n = len(o.data.loop_triangles)
        except Exception:
            n = 0
        tris[o.name] = n
        total += n

    print('=' * 70)
    print('场景:', bpy.data.filepath)
    print('物件总数: %d' % len(objs))
    for t, c in by_type.most_common():
        print('   %-12s %d' % (t, c))
    print('网格物件: %d   三角面合计: %d   平均: %d'
          % (len(meshes), total, total // max(1, len(meshes))))
    heavy = sorted(tris.items(), key=lambda x: -x[1])[:10]
    print('最重 10 件:')
    for n, c in heavy:
        print('   %-38s %8d 面' % (n[:38], c))

    # 集合结构
    print('\n集合（前 12）:')
    for c in list(bpy.data.collections)[:12]:
        print('   %-30s %4d 物件' % (c.name[:30], len(c.objects)))

    # 材质与程序化节点
    mats = list(bpy.data.materials)
    proc_nodes = ('TEX_NOISE', 'TEX_VORONOI', 'TEX_WAVE', 'TEX_MUSGRAVE',
                  'VALTORGB', 'TEX_BRICK', 'TEX_CHECKER', 'TEX_GRADIENT')
    risky = []
    for m in mats:
        if not m.use_nodes or not m.node_tree:
            continue
        bad = [n.type for n in m.node_tree.nodes if n.type in proc_nodes]
        if bad:
            risky.append((m.name, sorted(set(bad))))
    print('\n材质数: %d   含程序化节点的: %d（导出 glTF 会丢这些节点）'
          % (len(mats), len(risky)))
    for n, bad in risky[:8]:
        print('   %-28s %s' % (n[:28], ','.join(bad)))
    if len(risky) > 8:
        print('   … 另外 %d 个' % (len(risky) - 8))

    # 贴图
    imgs = list(bpy.data.images)
    packed = 0
    big = []
    for im in imgs:
        if im.packed_file:
            packed += 1
        try:
            w, h = im.size
        except Exception:
            w, h = 0, 0
        if max(w, h) > 2048:
            big.append((im.name, w, h))
    print('\n贴图数: %d   已打包: %d   超过 2048 的: %d' % (len(imgs), packed, len(big)))
    for n, w, h in big[:8]:
        print('   %-32s %dx%d' % (n[:32], w, h))

    # 动画
    acts = list(bpy.data.actions)
    print('\n动作(Action)数: %d' % len(acts))
    print('=' * 70)


if __name__ == '__main__':
    main()
