# -*- coding: utf-8 -*-
"""
pack_textures.py —— glTF 外置贴图按「用途」分别压缩（不是一刀切）
济宁米多信息科技有限公司 · 创世 Genesis 资产链路

为什么要分用途
  颜色图（baseColor/emissive）是人眼看 sRGB，有损压（WebP q88）几乎无损。
  法线图/ORM 是**逐像素数据**，有损压 = 方向/粗糙度逐像素抖动 →
  表面上就是一片沙点（实测：整包压 WebP 后沙发全是白黑噪点，关掉法线就干净）。
  所以：颜色 → WebP 有损；法线/ORM → 保持 PNG 但降分辨率。

规则（默认）
  baseColor / emissive       → WebP q88，最长边 ≤ --color-max (2048)
  normalTexture              → PNG，最长边 ≤ --normal-max (1024)
  occlusion/metallicRoughness→ PNG，最长边 ≤ --orm-max   (1024)

用法
  python tools/pack_textures.py --dir <导出目录>/gltf [--quality 88]
"""
import os
import sys
import json
import argparse
import glob

from PIL import Image

NORMAL_KEYS = ('normalTexture',)
ORM_KEYS = ('occlusionTexture', 'metallicRoughnessTexture')


def parse():
    p = argparse.ArgumentParser()
    p.add_argument('--dir', required=True)
    p.add_argument('--color-max', type=int, default=2048)
    p.add_argument('--normal-max', type=int, default=1024)
    p.add_argument('--orm-max', type=int, default=1024)
    p.add_argument('--quality', type=int, default=88)
    return p.parse_args()


def fit(im, maxsize):
    w, h = im.size
    m = max(w, h)
    if m <= maxsize:
        return im, False
    s = maxsize / float(m)
    return im.resize((max(1, int(w * s)), max(1, int(h * s))), Image.LANCZOS), True


def collect_usage(gltf_paths):
    """统计每个图片 uri 被当作什么用（normal / orm / color），从严到宽"""
    usage = {}
    for gp in gltf_paths:
        try:
            j = json.load(open(gp, encoding='utf-8'))
        except Exception:
            continue
        texs = j.get('textures', [])
        imgs = j.get('images', [])

        def mark(tinfo, kind):
            if not tinfo or 'index' not in tinfo:
                return
            ti = tinfo['index']
            if ti >= len(texs):
                return
            src = texs[ti].get('source')
            if src is None or src >= len(imgs):
                return
            uri = imgs[src].get('uri')
            if not uri or uri.startswith('data:'):
                return
            cur = usage.get(uri)
            rank = {'color': 0, 'orm': 1, 'normal': 2}
            if cur is None or rank[kind] > rank[cur]:
                usage[uri] = kind

        for m in j.get('materials', []):
            mark(m.get('normalTexture'), 'normal')
            mark(m.get('emissiveTexture'), 'color')
            for k in ORM_KEYS:
                mark(m.get(k), 'orm')
            pbr = m.get('pbrMetallicRoughness') or {}
            mark(pbr.get('baseColorTexture'), 'color')
            mark(pbr.get('metallicRoughnessTexture'), 'orm')
    return usage


def main():
    a = parse()
    d = a.dir
    gltfs = glob.glob(os.path.join(d, '*.gltf'))
    if not gltfs:
        print('[pack] 目录里没有 .gltf：%s' % d)
        return
    usage = collect_usage(gltfs)
    print('[pack] 引用到的贴图 %d 张' % len(usage))

    rename = {}
    stats = {'normal': [0, 0, 0], 'orm': [0, 0, 0], 'color': [0, 0, 0]}
    before = after = 0

    for uri, kind in sorted(usage.items()):
        src = os.path.join(d, uri)
        if not os.path.exists(src):
            continue
        sz = os.path.getsize(src)
        before += sz
        try:
            im = Image.open(src)
            im.load()
        except Exception as e:
            print('[pack] 跳过 %s（%s）' % (uri, e))
            after += sz
            continue

        if kind == 'color':
            im, _ = fit(im.convert('RGB'), a.color_max)
            out = os.path.splitext(src)[0] + '.webp'
            im.save(out, 'WEBP', quality=a.quality, method=4)
        else:
            maxs = a.normal_max if kind == 'normal' else a.orm_max
            im, _ = fit(im, maxs)
            out = os.path.splitext(src)[0] + '.png'
            im.save(out, 'PNG', optimize=True)

        new_sz = os.path.getsize(out)
        after += new_sz
        if os.path.abspath(out) != os.path.abspath(src):
            rename[uri] = os.path.basename(out)
        stats[kind][0] += 1
        stats[kind][1] += sz
        stats[kind][2] += new_sz
        if os.path.abspath(out) != os.path.abspath(src):
            try:
                os.remove(src)
            except Exception:
                pass

    # 回写 gltf 的 uri
    referenced = set()
    for gp in gltfs:
        j = json.load(open(gp, encoding='utf-8'))
        changed = False
        for im in j.get('images', []):
            u = im.get('uri')
            if u in rename:
                im['uri'] = rename[u]
                if im.get('mimeType') == 'image/png' and rename[u].lower().endswith('.webp'):
                    im['mimeType'] = 'image/webp'
                changed = True
            if im.get('uri') and not str(im['uri']).startswith('data:'):
                referenced.add(os.path.basename(im['uri']))
        if changed:
            with open(gp, 'w', encoding='utf-8', newline='\n') as f:
                json.dump(j, f, ensure_ascii=False, separators=(',', ':'))

    # 清理孤儿贴图（导出器会为同一张图写多份 -1/-2 变体，gltf 里只引用其中一份）
    ext = ('.png', '.jpg', '.jpeg', '.webp', '.ktx2')
    orphans, orphan_bytes = 0, 0
    for name in os.listdir(d):
        p = os.path.join(d, name)
        if not os.path.isfile(p) or not name.lower().endswith(ext):
            continue
        if name in referenced:
            continue
        try:
            orphan_bytes += os.path.getsize(p)
            os.remove(p)
            orphans += 1
        except Exception:
            pass

    print('[pack] 完成：%.1f MB → %.1f MB' % (before / 1048576, after / 1048576))
    for k, (n, b, aft) in stats.items():
        print('   %-7s %2d 张  %.1f → %.1f MB' % (k, n, b / 1048576, aft / 1048576))
    if orphans:
        print('[pack] 清理孤儿贴图 %d 个，回收 %.1f MB' % (orphans, orphan_bytes / 1048576))


if __name__ == '__main__':
    main()
