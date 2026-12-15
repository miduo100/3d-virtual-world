# -*- coding: utf-8 -*-
"""
export_parts.py —— 把 Blender 场景按面数预算拆件，导出 GLB/glTF + 场景清单
济宁米多信息科技有限公司 · 创世 Genesis 资产链路

为什么要有「面数预算装箱」
  创世入库有一道闸：单件 60k 面 / 100MB。一个真实美术场景动辄几百万面，
  按「一个物件一个 GLB」拆会得到几百个碎片（单片叶子、单朵花），
  按「一个集合一个 GLB」合又会超过 60k 被拒。
  所以按几何体量装箱：同一区域的物件攒到接近预算就封一箱，得到一个
  既不过闸、又是连续几何的大块。20 来个箱子就是一个场景。

对每件做的事（顺序很重要）
  0. 打通视图层 + 解除父子关系
     —— 真实场景几乎都有多个 View Layer 和排除的集合，物件在 scene.objects
        里能列出但 select_set 会报 not in View Layer；美术物件还常挂在 Empty
        下，父级变换会污染 obj.location。
  1. 烘旋转缩放、轴心归底面中心、location 归零后导出
     —— world_objects 的 rotation_x/z 恒为 0，倾斜只能进几何；
        轴心在脚下物件才站得住；GLB 必须纯局部坐标，否则双重偏移。
  2. 超预算的单件自动减面（Decimate）
  3. 贴图统一降分辨率（移动端欢迎 1024）
  4. 世界坐标转 glTF/Three.js：
        gl_x = bl_x , gl_y = bl_z , gl_z = -bl_y

用法
  blender --background <scene.blend> --python export_parts.py -- \
      --out-dir D:/parts \
      [--group budget|object|collection] [--budget-tris 55000] \
      [--max-tris 60000] [--decimate] [--tex-size 1024] \
      [--exclude "maple,grid"] [--fit-size 60] \
      [--format GLB|GLTF_SEPARATE]
"""
import bpy
import sys
import os
import re
import json
import math
from mathutils import Vector


def parse_args():
    argv = sys.argv
    args = argv[argv.index('--') + 1:] if '--' in argv else []
    o = {'out_dir': None, 'collection': None, 'max_tris': 60000,
         'group': 'budget', 'budget_tris': 55000, 'image_format': 'AUTO',
         'fit_size': 0.0, 'exclude': [], 'decimate': False,
         'tex_size': 0, 'format': 'GLB',
         'bake': False, 'bake_size': 2048, 'bake_samples': 4, 'simplify': True,
         'scale': 0.0, 'fit_height': 0.0}
    i = 0
    while i < len(args):
        a = args[i]
        if a == '--decimate':
            o['decimate'] = True
            i += 1
            continue
        if a == '--bake':
            o['bake'] = True
            i += 1
            continue
        if a == '--no-simplify':
            o['simplify'] = False
            i += 1
            continue
        v = args[i + 1] if i + 1 < len(args) else None
        if a == '--out-dir':
            o['out_dir'] = v
        elif a == '--collection':
            o['collection'] = v
        elif a == '--max-tris':
            o['max_tris'] = int(v)
        elif a == '--budget-tris':
            o['budget_tris'] = int(v)
        elif a == '--group':
            o['group'] = v
        elif a == '--image-format':
            o['image_format'] = (v or 'AUTO').upper()
        elif a == '--fit-size':
            o['fit_size'] = float(v)
        elif a == '--scale':
            o['scale'] = float(v)
        elif a == '--fit-height':
            o['fit_height'] = float(v)
        elif a == '--exclude':
            o['exclude'] = [s.strip().lower() for s in (v or '').split(',') if s.strip()]
        elif a == '--tex-size':
            o['tex_size'] = int(v)
        elif a == '--format':
            o['format'] = (v or 'GLB').upper()
        elif a == '--bake-size':
            o['bake_size'] = int(v)
            o['bake'] = True
        elif a == '--bake-samples':
            o['bake_samples'] = int(v)
        i += 2
    return o


def is_excluded(name, patterns):
    n = name.lower()
    return any(p in n for p in patterns)


# ---------------------------------------------------------------- 视图层 / 父子
def enable_layer_collections(lc):
    try:
        lc.exclude = False
        lc.hide_viewport = False
        lc.collection.hide_viewport = False
    except Exception:
        pass
    for ch in lc.children:
        enable_layer_collections(ch)


def view_layer_meshes(exclude):
    out = []
    for o in bpy.context.view_layer.objects:
        if o.type != 'MESH':
            continue
        if is_excluded(o.name, exclude):
            continue
        try:
            if not o.visible_get():
                continue
        except Exception:
            pass
        out.append(o)
    return out


def unparent_all(objs):
    for o in objs:
        if o.parent is not None:
            try:
                mw = o.matrix_world.copy()
                o.parent = None
                o.matrix_world = mw
            except Exception:
                pass


def tris_of(o):
    try:
        o.data.calc_loop_triangles()
        return len(o.data.loop_triangles)
    except Exception:
        return 0


def world_center(o):
    try:
        c = sum((o.matrix_world @ Vector(v) for v in o.bound_box), Vector()) / 8.0
    except Exception:
        c = o.location.copy()
    return c


# ---------------------------------------------------------------- 装箱
def explode_large(objs, budget):
    """超预算的物件先按「松散块」拆开（一个物件里往往塞了几十件家什），
    避免直接减面把软装压塌。拆完仍超预算的，后面再减面。"""
    out = []
    for o in objs:
        if tris_of(o) <= budget:
            out.append(o)
            continue
        bpy.ops.object.select_all(action='DESELECT')
        o.select_set(True)
        bpy.context.view_layer.objects.active = o
        before = len(bpy.context.view_layer.objects)
        try:
            bpy.ops.object.mode_set(mode='EDIT')
            bpy.ops.mesh.select_all(action='SELECT')
            bpy.ops.mesh.separate(type='LOOSE')
            bpy.ops.object.mode_set(mode='OBJECT')
        except Exception:
            try:
                bpy.ops.object.mode_set(mode='OBJECT')
            except Exception:
                pass
            out.append(o)
            continue
        pieces = [x for x in bpy.context.selected_objects if x.type == 'MESH']
        if len(pieces) <= 1:
            out.append(o)
        else:
            out.extend(pieces)
            print('[export] 松散块拆分: %s → %d 块（原 %d 面）'
                  % (o.name, len(pieces), tris_of(pieces[0])))
    return out


def pack_groups(objs, budget):
    """按空间邻近顺序累加，攒到预算就封箱（保证几何连续、件数可控）"""
    items = [(o, tris_of(o)) for o in objs]
    items.sort(key=lambda it: (round(world_center(it[0]).x / 8.0),
                               round(world_center(it[0]).z / 8.0),
                               round(world_center(it[0]).y / 4.0)))
    groups, cur, cur_n = [], [], 0
    for o, n in items:
        if cur and cur_n + n > budget:
            groups.append(cur)
            cur, cur_n = [], 0
        cur.append(o)
        cur_n += n
    if cur:
        groups.append(cur)
    return groups


def build_parts(o):
    if o['group'] == 'collection':
        colls = ([bpy.data.collections.get(o['collection'])] if o['collection']
                 else list(bpy.data.collections))
        parts = []
        for c in colls:
            if not c:
                continue
            ms = [x for x in c.all_objects if x.type == 'MESH'
                  and not x.hide_get() and not is_excluded(x.name, o['exclude'])]
            if ms:
                parts.append({'name': c.name, 'cn': c.name, 'objs': ms})
        return parts

    objs = view_layer_meshes(o['exclude'])
    if o['collection']:
        c = bpy.data.collections.get(o['collection'])
        if not c:
            raise SystemExit('[export] 找不到集合: %s' % o['collection'])
        keep = {x.name for x in c.all_objects}
        objs = [x for x in objs if x.name in keep]

    if o['group'] == 'object':
        return [{'name': x.name, 'cn': x.get('cn_name') or x.name, 'objs': [x]}
                for x in objs]

    if o['group'] == 'semantic':
        # 语义优先：一个集合 = 一个世界对象（名字可读、能单独选中）
        # 只有超过面数预算的集合才继续按空间装箱切分
        live = {x.name for x in objs}
        used = set()
        parts = []
        colls = sorted(bpy.data.collections,
                       key=lambda c: -len([x for x in c.all_objects if x.type == 'MESH']))
        for c in colls:
            if is_excluded(c.name, o['exclude']):
                continue
            ms = [x for x in c.all_objects
                  if x.type == 'MESH' and not x.hide_get()
                  and x.name in live and x.name not in used
                  and not is_excluded(x.name, o['exclude'])]
            if not ms:
                continue
            used.update(x.name for x in ms)
            total = sum(tris_of(x) for x in ms)
            if total <= o['budget_tris']:
                parts.append({'name': c.name, 'cn': c.name, 'objs': ms})
            else:
                ex = explode_large(ms, o['budget_tris'])
                for i, g in enumerate(pack_groups(ex, o['budget_tris']), 1):
                    parts.append({'name': '%s_%02d' % (c.name, i),
                                  'cn': '%s-%02d' % (c.name, i), 'objs': g})
        left = [x for x in objs if x.name not in used]
        if left:
            for i, g in enumerate(pack_groups(left, o['budget_tris']), 1):
                parts.append({'name': 'misc_%02d' % i, 'cn': '零散-%02d' % i, 'objs': g})
        return parts

    objs = explode_large(objs, o['budget_tris'])
    groups = pack_groups(objs, o['budget_tris'])
    parts = []
    for i, g in enumerate(groups, 1):
        parts.append({'name': 'chunk_%02d' % i, 'cn': '场景块-%02d' % i, 'objs': g})
    return parts


# ---------------------------------------------------------------- 贴图
def resize_images(max_size):
    """把过大的打包贴图统一降分辨率，避免每件 GLB 内嵌巨图"""
    n, saved = 0, 0
    for im in list(bpy.data.images):
        try:
            w, h = im.size
        except Exception:
            continue
        if not w or not h or max(w, h) <= max_size:
            continue
        f = max_size / float(max(w, h))
        try:
            im.scale(max(1, int(w * f)), max(1, int(h * f)))
            n += 1
        except Exception:
            pass
    return n


# ---------------------------------------------------------------- 导出
def origin_to_bottom_center(obj):
    corners = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    cx = sum(c.x for c in corners) / 8.0
    cy = sum(c.y for c in corners) / 8.0
    cz = min(c.z for c in corners)
    bpy.context.scene.cursor.location = (cx, cy, cz)
    bpy.ops.object.origin_set(type='ORIGIN_CURSOR')
    return obj.location.copy()


def part_size(fpath, out_dir):
    """单件体积 = .gltf + 它自己的 .bin（贴图是共享的，不重复计入）"""
    try:
        total = os.path.getsize(fpath)
    except OSError:
        return 0
    if fpath.lower().endswith('.gltf'):
        try:
            j = json.load(open(fpath, encoding='utf-8'))
            for b in j.get('buffers', []):
                u = b.get('uri')
                if u and not u.startswith('data:'):
                    p = os.path.join(out_dir, u)
                    if os.path.exists(p):
                        total += os.path.getsize(p)
        except Exception:
            pass
    return total


def dir_total(out_dir):
    tot = 0
    for name in os.listdir(out_dir):
        p = os.path.join(out_dir, name)
        if os.path.isfile(p):
            tot += os.path.getsize(p)
    return tot


def export_obj(obj, filepath, o):
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    fmt = 'GLTF_SEPARATE' if o['format'] == 'GLTF_SEPARATE' else 'GLB'
    kw = dict(
        filepath=filepath,
        export_format=fmt,
        use_selection=True,
        export_yup=True,
        export_apply=False,
        export_animations=False,
        export_cameras=False,
        export_lights=False,
        export_extras=True,
    )
    if o['image_format'] and o['image_format'] != 'AUTO':
        kw['export_image_format'] = o['image_format']
    try:
        bpy.ops.export_scene.gltf(**kw)
    except TypeError:
        for k in ('export_extras', 'export_lights', 'export_cameras',
                  'export_animations', 'export_apply', 'export_image_format'):
            kw.pop(k, None)
        bpy.ops.export_scene.gltf(**kw)


PROC_NODES = {'TEX_NOISE', 'TEX_VORONOI', 'TEX_WAVE', 'TEX_MUSGRAVE', 'VALTORGB',
              'TEX_BRICK', 'TEX_CHECKER', 'TEX_GRADIENT', 'TEX_MAGIC'}


def _ramp_color(ramp, v):
    els = sorted(ramp.elements, key=lambda e: e.position)
    if not els:
        return None
    if v <= els[0].position:
        return tuple(els[0].color)[:3]
    if v >= els[-1].position:
        return tuple(els[-1].color)[:3]
    for a, b in zip(els, els[1:]):
        if a.position <= v <= b.position:
            t = (v - a.position) / max(1e-6, b.position - a.position)
            ca, cb = tuple(a.color), tuple(b.color)
            return tuple(ca[i] + (cb[i] - ca[i]) * t for i in range(3))
    return None


def _sock(node, key):
    """安全取输入插座：整数索引越界、名字不存在都返回 None（bpy 集合的 get 会抛）"""
    try:
        if isinstance(key, int):
            return node.inputs[key] if 0 <= key < len(node.inputs) else None
        return node.inputs.get(key)
    except Exception:
        return None


def resolve_const_color(nt, sock, depth=0):
    """把一条材质链在「常量输入」下的结果算出来；算不出（依赖图片/UV）就返回 None。
    目的：程序化 ColorRamp 只要输入是常量，它输出的就是一个固定颜色，
    直接写进 Base Color 因子，效果和原来一致，且不用烘焙。"""
    if depth > 6 or sock is None:
        return None
    if not sock.links:
        try:
            v = sock.default_value
            return (float(v[0]), float(v[1]), float(v[2]))
        except Exception:
            return None
    n = sock.links[0].from_node
    if n.type == 'RGB':
        c = n.outputs[0].default_value
        return (float(c[0]), float(c[1]), float(c[2]))
    if n.type == 'VALUE':
        v = float(n.outputs[0].default_value)
        return (v, v, v)
    if n.type == 'VALTORGB':
        fac = n.inputs.get('Fac')
        v = None
        if fac is not None:
            if not fac.links:
                v = float(fac.default_value)
            else:
                fn = fac.links[0].from_node
                if fn.type == 'VALUE':
                    v = float(fn.outputs[0].default_value)
                elif fn.type == 'RGB':
                    v = float(fn.outputs[0].default_value[0])
        if v is None:
            return None
        return _ramp_color(n.color_ramp, v)
    if n.type == 'CURVE_RGB':
        fn = n.inputs.get('Fac')
        if fn is not None and not fn.links:
            try:
                return tuple(float(x) for x in fn.default_value)[:3]
            except Exception:
                return None
        return None
    if n.type == 'HUE_SAT':
        base = resolve_const_color(nt, n.inputs.get('Color'), depth + 1)
        return base
    if n.type in ('MIX_RGB', 'MIX'):
        if n.type == 'MIX':
            f, sa, sb = _sock(n, 'Factor'), _sock(n, 'A'), _sock(n, 'B')
        else:
            f, sa, sb = _sock(n, 0), _sock(n, 1), _sock(n, 2)
        a = resolve_const_color(nt, sa, depth + 1)
        b = resolve_const_color(nt, sb, depth + 1)
        fv = 0.5
        if f is not None and not f.links:
            try:
                fv = float(f.default_value)
            except Exception:
                fv = 0.5
        if a and b:
            return tuple(a[i] * (1 - fv) + b[i] * fv for i in range(3))
        return a or b
    # TEX_IMAGE / UV / 坐标类 → 依赖贴图或空间，不能折成常量
    return None


def fallback_flat_color(nt):
    """占位色：只用于「无图片依赖」的程序化材质。
    典型例子 Alumin：底色 = ColorRamp ← Layer Weight（按视角白→黑）。
    这种在 glTF 里无法表达，也不能烘焙（烘某一瞬间的视角就会烤成黑块，
    上一版金属发黑正是这个原因）。取渐变的首个色标（正视角基准色）最接近原意。
    链里一旦有图片贴图就返回 None，绝不用占位色覆盖真实贴图。"""
    if any(n.type == 'TEX_IMAGE' for n in nt.nodes):
        return None
    ramps = [n for n in nt.nodes if n.type == 'VALTORGB']
    if ramps:
        els = sorted(ramps[0].color_ramp.elements, key=lambda e: e.position)
        if els:
            return tuple(els[0].color)[:3]
    for n in nt.nodes:
        if n.type == 'RGB':
            c = n.outputs[0].default_value
            return (float(c[0]), float(c[1]), float(c[2]))
    return None


def simplify_procedural_materials():
    """A 方案的核心：不烘焙、不重展 UV。
    对含程序化节点的材质，只做两件不损失贴图的事：
      ① Base Color 若整条链能折成常量（ColorRamp + 常量输入），落成材质参数；
      ② 程序化节点驱动的微小凹凸（BUMP）断开，避免 glTF 导出报错或画出乱法线。
    其余材质（78 个本来就有图片贴图的）一律不动，原 UV、原贴图全部保留。"""
    changed, bumped, skipped = [], [], []
    approx = []
    for m in bpy.data.materials:
        if not m.use_nodes or not m.node_tree:
            continue
        nt = m.node_tree
        if not any(n.type in PROC_NODES for n in nt.nodes):
            continue
        bsdf = next((n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED'), None)
        if not bsdf:
            skipped.append(m.name)
            continue

        nrm = bsdf.inputs.get('Normal')
        if nrm is not None and nrm.links:
            fn = nrm.links[0].from_node
            if fn.type == 'BUMP':
                h = fn.inputs.get('Height')
                if h is not None and h.links and h.links[0].from_node.type in PROC_NODES:
                    nt.links.remove(nrm.links[0])
                    bumped.append(m.name)

        bc = bsdf.inputs.get('Base Color')
        if bc is not None:
            col = resolve_const_color(nt, bc)
            if col is None and bc.links and bc.links[0].from_node.type in PROC_NODES:
                col = fallback_flat_color(nt)
                if col is not None:
                    approx.append(m.name)
            if col is not None:
                for l in list(bc.links):
                    nt.links.remove(l)
                bc.default_value = (col[0], col[1], col[2], 1.0)
                changed.append(m.name)
            elif bc.links:
                skipped.append(m.name)
    print('[simplify] 精确折成常量 %d 个，取基准色 %d 个，断开程序化凹凸 %d 个，保留原样 %d 个'
          % (len(changed) - len(approx), len(approx), len(bumped), len(skipped)))
    if skipped:
        print('[simplify] 未能处理（多为带图片的混合链）:', ','.join(skipped[:8]))
    return changed, bumped, skipped


def bake_part(obj, size, samples):
    """把一个块的所有材质烘成一张贴图，接回各材质的 Base Color。
    为什么烘整块而不是逐材质：逐材质/逐物件会产出几百张图，每件 GLB 内嵌后体积爆炸。
    整块一张图 = 一个块只带一张贴图，glTF 体积可控，且程序化节点（Noise/ColorRamp）
    的视觉能保住 —— 这是「效果拉满」与「凑合」的分界线。
    """
    me = obj.data
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj

    # 没有 UV 或 UV 重叠 → 重展一次（烘焙必须有互不重叠的 UV 岛）
    need_uv = len(me.uv_layers) == 0
    if not need_uv:
        try:
            need_uv = len(me.uv_layers.active.data) == 0
        except Exception:
            need_uv = True
    if need_uv:
        try:
            bpy.ops.object.mode_set(mode='EDIT')
            bpy.ops.mesh.select_all(action='SELECT')
            bpy.ops.uv.smart_project(angle_limit=1.15, island_margin=0.002)
            bpy.ops.object.mode_set(mode='OBJECT')
        except Exception as e:
            print('[bake] %s 展 UV 失败: %s' % (obj.name, e))
            return None

    img = bpy.data.images.new('BAKE_' + obj.name, size, size, alpha=False)
    targets = []
    for slot in obj.material_slots:
        mat = slot.material
        if not mat or not mat.use_nodes or not mat.node_tree:
            continue
        node = mat.node_tree.nodes.new('ShaderNodeTexImage')
        node.image = img
        node.select = True
        mat.node_tree.nodes.active = node
        targets.append((mat.node_tree, node))
    if not targets:
        bpy.data.images.remove(img)
        return None

    scn = bpy.context.scene
    scn.render.engine = 'CYCLES'
    scn.cycles.device = 'CPU'
    scn.cycles.samples = samples
    scn.render.bake.margin = 4
    try:
        bpy.ops.object.bake(type='DIFFUSE', pass_filter={'COLOR'},
                            use_clear=True, margin=4)
    except Exception as e:
        print('[bake] %s 烘焙失败: %s' % (obj.name, e))
        return None

    # 把烘出来的图接到 Base Color（保留金属度/粗糙度/法线，别把金属变成纯黑）
    for nt, node in targets:
        bsdf = next((n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED'), None)
        if not bsdf:
            continue
        inp = bsdf.inputs.get('Base Color')
        if inp is None:
            continue
        for l in list(inp.links):
            nt.links.remove(l)
        nt.links.new(node.outputs['Color'], inp)

    try:
        img.pack()
    except Exception:
        pass
    return img


def decimate_to(obj, target):
    cur = tris_of(obj)
    if cur <= target:
        return cur, False
    mod = obj.modifiers.new('dec', 'DECIMATE')
    mod.ratio = max(0.02, target / float(cur))
    bpy.context.view_layer.objects.active = obj
    try:
        bpy.ops.object.modifier_apply(modifier=mod.name)
    except Exception:
        try:
            obj.modifiers.remove(mod)
        except Exception:
            pass
        return cur, False
    return tris_of(obj), True


def main():
    a = parse_args()
    if not a['out_dir']:
        raise SystemExit('必须指定 --out-dir')
    ext = '.gltf' if a['format'] == 'GLTF_SEPARATE' else '.glb'
    out_dir = os.path.join(a['out_dir'], 'gltf' if a['format'] == 'GLTF_SEPARATE' else 'glb')
    os.makedirs(out_dir, exist_ok=True)

    enable_layer_collections(bpy.context.view_layer.layer_collection)
    try:
        bpy.context.view_layer.update()
    except Exception:
        pass
    if bpy.context.object is not None and bpy.context.object.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')

    if a['simplify']:
        simplify_procedural_materials()

    if a['tex_size'] > 0:
        n = resize_images(a['tex_size'])
        print('[export] 贴图降分辨率: %d 张 → 上限 %dpx' % (n, a['tex_size']))

    parts = build_parts(a)
    unparent_all([o for p in parts for o in p['objs']])
    print('[export] 粒度=%s 件数=%d 预算=%d 面/件'
          % (a['group'], len(parts), a['budget_tris']))

    manifest = {'version': 1, 'generator': 'export_parts.py', 'coord': 'gltf-yup',
                'group': a['group'], 'objects': []}
    lines, warn, failed, decimated = [], [], [], []
    baked = []
    used_names = set()

    for part in sorted(parts, key=lambda p: p['name']):
        objs = [x for x in part['objs'] if x.name in bpy.context.view_layer.objects]
        if not objs:
            continue
        try:
            bpy.ops.object.select_all(action='DESELECT')
            for x in objs:
                x.select_set(True)
            bpy.context.view_layer.objects.active = objs[0]
        except Exception as e:
            failed.append('%s 选中失败：%s' % (part['name'], e))
            continue

        if len(objs) > 1:
            try:
                bpy.ops.object.join()
            except Exception as e:
                failed.append('%s 合并失败：%s' % (part['name'], e))
                continue
        obj = bpy.context.active_object

        try:
            bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
        except Exception:
            pass

        # 超预算的单件减面
        before = tris_of(obj)
        if a['decimate'] and before > a['max_tris']:
            after, ok = decimate_to(obj, int(a['max_tris'] * 0.95))
            if ok:
                decimated.append('%s %d → %d 面' % (part['name'], before, after))

        # 材质烘焙（减面之后再烘，贴图才对得上最终几何）
        if a['bake']:
            img = bake_part(obj, a['bake_size'], a['bake_samples'])
            if img is not None:
                baked.append(part['name'])

        try:
            origin = origin_to_bottom_center(obj)
        except Exception as e:
            failed.append('%s 归轴心失败：%s' % (part['name'], e))
            continue

        lb = [Vector(c) for c in obj.bound_box]
        wx0, wx1 = origin.x + min(v.x for v in lb), origin.x + max(v.x for v in lb)
        wy0, wy1 = origin.y + min(v.y for v in lb), origin.y + max(v.y for v in lb)
        wz0, wz1 = origin.z + min(v.z for v in lb), origin.z + max(v.z for v in lb)
        gbox = [wx0, wz0, -wy1, wx1, wz1, -wy0]

        obj.location = (0.0, 0.0, 0.0)

        base = part['name'].replace('/', '_').replace('\\', '_')
        base = re.sub(r'[^\w\-.]+', '_', base).strip('._') or 'part'
        cand, n = base, 2
        while cand.lower() in used_names:
            cand = '%s_%d' % (base, n)
            n += 1
        used_names.add(cand.lower())
        fname = cand + ext
        fpath = os.path.join(out_dir, fname)

        try:
            export_obj(obj, fpath, a)
        except Exception as e:
            failed.append('%s 导出失败：%s' % (part['name'], e))
            obj.location = origin
            continue
        obj.location = origin

        tris = tris_of(obj)
        size = part_size(fpath, out_dir)
        rec = {
            'file': fname,
            'name': part['cn'],
            'type': 'uploaded_model',
            'pos': [round(origin.x, 4), round(origin.z, 4), round(-origin.y, 4)],
            'rot_y': 0.0,
            'scale': 1.0,
            'collision': bool(obj.get('collision', True)),
            'tris': tris,
            'bytes': size,
            'bbox': [round(v, 3) for v in gbox],
        }
        manifest['objects'].append(rec)
        lines.append('%-30s %8d 面 %9.1f KB  pos=(%.2f, %.2f, %.2f)'
                     % (fname[:30], tris, size / 1024.0,
                        rec['pos'][0], rec['pos'][1], rec['pos'][2]))
        if tris > a['max_tris']:
            warn.append('%s 面数 %d 超阈值（会被入库闸拒）' % (fname, tris))
        if size > 100 * 1024 * 1024:
            warn.append('%s 体积 %.1fMB 超单文件 100MB' % (fname, size / 1048576.0))

    # 归一化
    raw_span = None
    if manifest['objects']:
        bs = manifest['objects']
        mnx = min(o['bbox'][0] for o in bs); mxx = max(o['bbox'][3] for o in bs)
        mny = min(o['bbox'][1] for o in bs); mxy = max(o['bbox'][4] for o in bs)
        mnz = min(o['bbox'][2] for o in bs); mxz = max(o['bbox'][5] for o in bs)
        raw_span = (mxx - mnx, mxy - mny, mxz - mnz)
        # 缩放基准三选一（优先级：显式 scale > 按高度 > 按足迹）
        # 真实建筑场景本身就是「米」，用 --scale 1 直接落进世界最准；
        # 1 单位 = 1 米时，2.7 米门高、1.7 米角色、2.6 米层高才对得上。
        s = 0.0
        if a['scale'] > 0:
            s = a['scale']
        elif a['fit_height'] > 0 and (mxy - mny) > 0:
            s = a['fit_height'] / (mxy - mny)
        elif a['fit_size'] > 0:
            s = a['fit_size'] / (max(mxx - mnx, mxz - mnz) or 1.0)
        if s > 0:
            cx, cz = (mnx + mxx) / 2.0, (mnz + mxz) / 2.0
            for o in bs:
                o['pos'] = [round((o['pos'][0] - cx) * s, 3),
                            round((o['pos'][1] - mny) * s, 3),
                            round((o['pos'][2] - cz) * s, 3)]
                o['scale'] = round(s, 5)

    with open(os.path.join(a['out_dir'], 'manifest.json'), 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)

    total_tris = sum(o['tris'] for o in manifest['objects'])
    total_bytes = sum(o['bytes'] for o in manifest['objects'])
    over = [o for o in manifest['objects'] if o['tris'] > a['max_tris']]

    report = [
        '粒度: %s   导出成功: %d   失败: %d' % (a['group'], len(manifest['objects']), len(failed)),
        '三角面合计: %d' % total_tris,
        '几何体积合计: %.1f MB（.gltf + .bin）' % (total_bytes / 1048576.0),
        '目录总体积（含共享贴图）: %.1f MB' % (dir_total(out_dir) / 1048576.0),
        '超 %d 面的件数: %d' % (a['max_tris'], len(over)),
    ]
    if raw_span:
        report.append('原始跨度: X %.1f  Y %.1f  Z %.1f' % raw_span)
    if a['fit_size'] > 0 and manifest['objects']:
        report.append('已归一化: 足迹 %.1f  缩放比 %.5f'
                      % (a['fit_size'], manifest['objects'][0]['scale']))
    if decimated:
        report.append('减面 %d 件:' % len(decimated))
        report.extend('  ~ ' + d for d in decimated)
    if a['bake']:
        report.append('材质烘焙: %d 件成功（%dpx）' % (len(baked), a['bake_size']))
    report.append('')
    report.extend('  x ' + f for f in failed[:20])
    report.extend('  ! ' + w for w in warn[:20])
    report.append('')
    report.extend(lines)
    txt = '\n'.join(report)
    with open(os.path.join(a['out_dir'], 'parts_report.txt'), 'w', encoding='utf-8') as f:
        f.write(txt + '\n')
    print('\n'.join(report[:16]))
    print('[export] 明细: %s' % os.path.join(a['out_dir'], 'parts_report.txt'))


if __name__ == '__main__':
    main()
