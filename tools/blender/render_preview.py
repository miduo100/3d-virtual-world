# -*- coding: utf-8 -*-
"""
render_preview.py —— 给场景出一张预览图（用来肉眼判断布局对不对）
用法: blender --background <scene.blend> --python render_preview.py -- --out preview.png [--samples 32]
"""
import bpy
import sys
import math


def parse_args():
    argv = sys.argv
    args = argv[argv.index('--') + 1:] if '--' in argv else []
    o = {'out': 'preview.png', 'samples': 32}
    for i, a in enumerate(args):
        if a == '--out' and i + 1 < len(args):
            o['out'] = args[i + 1]
        elif a == '--samples' and i + 1 < len(args):
            o['samples'] = int(args[i + 1])
    return o


def main():
    o = parse_args()

    # 目标点（场景中心略高）
    target = bpy.data.objects.new('aim', None)
    bpy.context.scene.collection.objects.link(target)
    target.location = (0, 0, 4)

    cam_data = bpy.data.cameras.new('preview_cam')
    cam_data.lens = 32
    cam = bpy.data.objects.new('preview_cam', cam_data)
    bpy.context.scene.collection.objects.link(cam)
    cam.location = (72, -92, 52)
    c = cam.constraints.new(type='TRACK_TO')
    c.target = target
    c.track_axis = 'TRACK_NEGATIVE_Z'
    c.up_axis = 'UP_Y'
    bpy.context.scene.camera = cam

    # 天光 + 一盏主灯
    world = bpy.data.worlds.new('preview_world')
    world.use_nodes = True
    bg = next((n for n in world.node_tree.nodes if n.type == 'BACKGROUND'), None)
    if bg:
        bg.inputs[0].default_value = (0.55, 0.68, 0.85, 1)
        bg.inputs[1].default_value = 1.6
    bpy.context.scene.world = world

    sun_data = bpy.data.lights.new('sun', type='SUN')
    sun_data.energy = 4.0
    sun_data.angle = math.radians(3)
    sun = bpy.data.objects.new('sun', sun_data)
    bpy.context.scene.collection.objects.link(sun)
    sun.location = (40, -30, 60)
    sc = sun.constraints.new(type='TRACK_TO')
    sc.target = target
    sc.track_axis = 'TRACK_NEGATIVE_Z'
    sc.up_axis = 'UP_Y'

    scn = bpy.context.scene
    scn.render.engine = 'CYCLES'
    scn.cycles.device = 'CPU'
    scn.cycles.samples = o['samples']
    scn.cycles.use_denoising = True
    scn.render.resolution_x = 1280
    scn.render.resolution_y = 720
    scn.render.resolution_percentage = 100
    scn.render.film_transparent = False
    scn.render.image_settings.file_format = 'PNG'
    scn.render.filepath = o['out']

    print('[preview] 渲染中 → %s' % o['out'])
    bpy.ops.render.render(write_still=True)
    print('[preview] 完成')


if __name__ == '__main__':
    main()
