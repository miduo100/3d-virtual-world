#!/usr/bin/env python3
"""
创世 Genesis · 场景包静态体检（不跑浏览器也能查的部分）

用法：
    python scene_pack_check.py <包.zip> [--json]

查什么（对应《创世场景接入提示词》第 7 节自检清单 + sceneAdmin.js 的上传规则）：
  A. 压缩包结构   —— 根目录有且只有一个 index.html；没有 node_modules/.git/src/package.json
  B. 路径与黑名单 —— 相对路径、无 ".."、无盘符、无服务端脚本扩展名
  C. 体积与数量   —— zip ≤300MB、解压 ≤500MB、单文件 ≤200MB、文件 ≤5000
  D. 资源引用     —— index.html 与 js/css 里的绝对路径（/开头）、外链 CDN
  E. manifest     —— genesis.scene.json 在包根、字段齐全、值域合法
  F. 打包卫生     —— 有没有把不该带的东西打进去（.map / .git / 大文件）

退出码：0 = 硬门槛全过；1 = 有硬错误（会被后台拒收）；2 = 有提醒项（后台会黄字提示）

* 济宁米多信息科技有限公司 · 创世 Genesis · 2026-12-19
"""
import json
import os
import re
import sys
import zipfile

MAX_ZIP = 300 * 1024 * 1024
MAX_TOTAL = 500 * 1024 * 1024
MAX_ENTRY = 200 * 1024 * 1024
MAX_FILES = 5000

BLOCKED_EXT = {
    '.php', '.phtml', '.php3', '.php4', '.php5', '.phar', '.jsp', '.jspx',
    '.asp', '.aspx', '.cgi', '.pl', '.py', '.rb', '.sh', '.bash', '.bat',
    '.cmd', '.ps1', '.vbs', '.exe', '.msi', '.dll', '.so', '.jar', '.com',
    '.scr', '.node',
}
BLOCKED_NAMES = {'.htaccess', '.user.ini', 'web.config', '.env'}

JUNK_DIRS = ('node_modules/', '.git/', 'src/', '.github/')
JUNK_FILES = ('package.json', 'package-lock.json', 'yarn.lock', 'tsconfig.json',
              'vite.config.js', 'webpack.config.js', '.env')

MANIFEST_FIELDS = ['genesis', 'id', 'name', 'version', 'entry', 'display', 'input',
                   'runtime', 'loading', 'quality', 'save', 'network', 'character',
                   'aiGenerated', 'licence', 'credits']


def check(path):
    errs, warns, notes = [], [], []
    z = zipfile.ZipFile(path)
    files = []
    for e in z.infolist():
        if e.is_dir():
            continue
        raw = e.filename.replace('\\', '/')
        segs = [s for s in raw.split('/') if s and s != '.']
        if not segs:
            continue
        files.append(('/'.join(segs), e.file_size))

    # ---- A 结构 ----
    htmls = [r for r, _ in files if r.lower().endswith('.html')]
    roots = {r.split('/')[0] for r in htmls}
    if not htmls:
        errs.append('包里没有任何 .html —— 找不到入口')
    elif len(htmls) > 1:
        errs.append('找到多个 html 入口（%d 个），无法确定哪个是场景：%s' % (len(htmls), ', '.join(htmls[:5])))
    elif '/' in htmls[0]:
        notes.append('入口在第一层文件夹（%s）—— 可以，但根目录更省事' % htmls[0])

    for jd in JUNK_DIRS:
        hit = [r for r, _ in files if r.startswith(jd)]
        if hit:
            errs.append('包里有 %s（%d 个文件）—— 源码包传上去会白屏' % (jd, len(hit)))
    for jf in JUNK_FILES:
        if jf in [r.split('/')[-1] for r, _ in files] and '/' not in jf:
            errs.append('包里有 %s —— 源码包传上去会白屏' % jf)

    # ---- B 路径与黑名单 ----
    total = 0
    for rel, size in files:
        if rel.startswith('/') or re.match(r'^[a-zA-Z]:', rel):
            errs.append('非法路径（绝对/带盘符）：%s' % rel)
            continue
        if '..' in rel.split('/'):
            errs.append('路径含 ..：%s' % rel)
            continue
        base = rel.split('/')[-1]
        ext = os.path.splitext(base)[1].lower()
        if ext in BLOCKED_EXT or base.lower() in BLOCKED_NAMES:
            errs.append('不允许的文件类型：%s' % rel)
        if size > MAX_ENTRY:
            errs.append('单文件超 %dMB：%s' % (MAX_ENTRY // 1048576, rel))
        total += size

    # ---- C 体积 ----
    zip_size = os.path.getsize(path)
    if zip_size > MAX_ZIP:
        errs.append('zip 超 %dMB（生产 Nginx 上限 200MB，实际传不上去）' % (MAX_ZIP // 1048576))
    if total > MAX_TOTAL:
        errs.append('解压后总大小超 %dMB' % (MAX_TOTAL // 1048576))
    if len(files) > MAX_FILES:
        errs.append('文件数超 %d' % MAX_FILES)

    # ---- D 资源引用 ----
    for rel, _ in files:
        if not rel.lower().endswith(('.html', '.js', '.css')):
            continue
        if rel.count('/') > 3:
            continue
        try:
            txt = z.read(rel).decode('utf8', 'ignore')
        except Exception:
            continue
        for m in re.findall(r'''(?:src|href)\s*=\s*["'](/(?!/|sdk/genesis-sdk\.js)[^"']+)["']''', txt):
            warns.append('%s 里有绝对路径资源 %s —— 挂到 /scenes/<slug>/ 下会 404' % (rel, m[:60]))
            break
        for m in re.findall(r'''(?:src|href)\s*=\s*["'](https?://[^"']+)["']''', txt):
            warns.append('%s 引用了外链 %s —— 对方网络不通就白屏，建议打进包里' % (rel, m[:60]))
            break
        if 'genesis-sdk.js' not in txt and rel.lower().endswith('.html'):
            notes.append('%s 没引 SDK（上传时会自动插，可不管）' % rel)

    # ---- E manifest ----
    manifest = None
    if 'genesis.scene.json' not in [r for r, _ in files]:
        errs.append('包根没有 genesis.scene.json —— 这不是合法的场景包')
    else:
        try:
            manifest = json.loads(z.read('genesis.scene.json').decode('utf8'))
        except Exception as ex:
            errs.append('genesis.scene.json 解析失败：%s' % ex)
        if manifest is not None:
            miss = [k for k in MANIFEST_FIELDS if k not in manifest]
            if miss:
                errs.append('manifest 缺字段：%s' % ', '.join(miss))
            if manifest.get('genesis') != 'scene/1':
                errs.append('manifest.genesis 应为 "scene/1"，实际 %r' % manifest.get('genesis'))
            entry = str(manifest.get('entry', ''))
            if not entry or '..' in entry or entry.startswith('/') or '://' in entry:
                errs.append('manifest.entry 非法（须相对路径、不含 .. 、不指外链）：%r' % entry)
            if (manifest.get('display') or {}).get('mode') != 'fullscreen':
                errs.append('manifest.display.mode 只能是 "fullscreen"')
            if (manifest.get('input') or {}).get('pointer') not in ('desktop-only', 'touch', 'both'):
                errs.append('manifest.input.pointer 取值非法')
            if (manifest.get('network') or {}).get('mode') not in ('none', 'sdk-realtime'):
                errs.append('manifest.network.mode 取值非法')
            if (manifest.get('character') or {}).get('mode') not in ('none', 'optional', 'full'):
                errs.append('manifest.character.mode 取值非法')
            if manifest.get('aiGenerated') is not True:
                errs.append('manifest.aiGenerated 必填且必须为 true')
            if not manifest.get('licence'):
                errs.append('manifest.licence 必填')
            if not isinstance(manifest.get('credits'), list) or not manifest.get('credits'):
                errs.append('manifest.credits 必填（数组，可为空则写 []）')
            if (manifest.get('save') or {}).get('schemaVersion') is None:
                errs.append('manifest.save.schemaVersion 必填')
            if (manifest.get('loading') or {}).get('protocol') != 'Genesis.loading':
                warns.append('manifest.loading.protocol 应为 "Genesis.loading"，否则宿主拿不到加载进度')
            if (manifest.get('runtime') or {}).get('worker'):
                warns.append('manifest.runtime.worker = true —— blob URL Worker 在沙箱下会被浏览器拒绝（P0 实测中）')

    # ---- F 打包卫生 ----
    maps = [r for r, _ in files if r.lower().endswith('.map')]
    if maps:
        warns.append('包里有 %d 个 sourcemap（.map）—— 调试用，别上线时带上' % len(maps))
    for rel, size in files:
        if size > 20 * 1024 * 1024:
            notes.append('大文件 %.1fMB：%s' % (size / 1048576, rel))

    return {
        'file': path,
        'files': len(files),
        'zipBytes': zip_size,
        'totalBytes': total,
        'errors': errs,
        'warnings': warns,
        'notes': notes,
        'manifest': manifest,
    }


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    path = sys.argv[1]
    as_json = '--json' in sys.argv
    r = check(path)
    if as_json:
        print(json.dumps({k: v for k, v in r.items() if k != 'manifest'}, ensure_ascii=False, indent=2))
    else:
        print('=' * 60)
        print('%s' % r['file'])
        print('文件 %d 个 ｜ zip %.1f MB ｜ 解压后 %.1f MB'
              % (r['files'], r['zipBytes'] / 1048576, r['totalBytes'] / 1048576))
        print('-' * 60)
        print('硬错误（会被拒收）:')
        for e in r['errors']:
            print('  X ' + e)
        if not r['errors']:
            print('  无')
        print('提醒项（后台黄字）:')
        for w in r['warnings']:
            print('  ! ' + w)
        if not r['warnings']:
            print('  无')
        print('说明:')
        for n in r['notes']:
            print('  - ' + n)
        if not r['notes']:
            print('  无')
        print('=' * 60)
        print('静态结论：' + ('通过 ✅（运行期还需无头体检）' if not r['errors'] else '不通过 ❌'))
    return 0 if not r['errors'] else 1


if __name__ == '__main__':
    sys.exit(main())
