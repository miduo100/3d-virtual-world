"""从已校验的干净发行包继承基础资源和 Linux 依赖，只从当前项目选取运行文件。"""
import argparse, hashlib, json, re, zipfile
from pathlib import Path
from sync_install_sql import sync, RELEASE_MIGRATIONS, TEMPLATE

ROOT = Path(__file__).resolve().parents[1]
BASE_HASH = 'a8db1d2a143e5519221c93e67f6a7bf3768c9f126d3435b5589fd005284bfb53'
MIG = 'database/migrations/'
TREES = ('src','database','starter-scene','public/js','public/css','public/i18n',
         'public/sdk','public/prompts','public/partials','public/assembly-preview',
         'public/agents','public/agent-samples','public/audio/genesis-v1','public/models/npc-studio')
SKIP = {'src/routes/characterTemplates/routes/read.js','public/_cmp.html','public/_preview_flat.html',
        'public/test_gaussian.html'}
def sha(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()
def check(test,msg):
    if not test: raise ValueError(msg)
def read(name):
    return (ROOT/name).read_bytes()
def text(name):
    return read(name).decode('utf-8-sig').replace('\r\n','\n')
def sql_files(old):
    added={p.name for p in (ROOT/MIG).glob('*.sql') if MIG+p.name not in old.namelist()}
    check(added==RELEASE_MIGRATIONS, '请复核 sync_install_sql.py 中的迁移顺序 '+str(added ^ RELEASE_MIGRATIONS))
    init=text('database/init.sql')
    check('WHERE NOT EXISTS (SELECT 1 FROM admin_users)' in init, '启动 SQL 不应重建另一个默认账号')
    for filename in ['public/admin_login.html','src/init_admin_users.js','src/database/init_admin_users.sql',
                     'src/database/init_admin_users_manual.sql','database/init.sql']:
        check('admin123456' not in text(filename), '请移除预置管理员密码 '+filename)
    sql, upgrade=sync(ROOT,write=True)
    return {'database/init.sql':init,TEMPLATE:sql,'database/release_upgrade.sql':upgrade}

def build(base,out,version):
    check(sha(base)==BASE_HASH,'基准包校验不符')
    check(re.fullmatch(r'\d{8}(-[a-z0-9]+)?',version),'日期格式 YYYYMMDD')
    out.mkdir(exist_ok=True,parents=True)
    full=out/f'genesis-new-world-{version}.zip'
    patch=out/f'genesis-update-{version}.zip'
    check(not full.exists() and not patch.exists() and not (out/'db_export.sql').exists() and not (out/'SHA256SUMS.txt').exists(),'请指定新的输出目录，已存在的文件不会被覆盖')
    with zipfile.ZipFile(base) as old:
        names=set(old.namelist())
        lock=json.loads(read('package-lock.json'))['packages']
        prior=json.loads(old.read('package-lock.json'))['packages']
        check(lock['']['dependencies']==json.loads(read('package.json'))['dependencies'],'依赖锁过期')
        for k,p in lock.items():
            if not k or p.get('dev'): continue
            check(all(p.get(i)==prior.get(k,{}).get(i) for i in ('version','integrity')),'需重建 Linux 依赖 '+k)
            if k+'/package.json' in names:
                check(json.loads(old.read(k+'/package.json'))['version']==p['version'],k)
            else:
                check(p.get('optional'),k)
        current={'package.json','package-lock.json','public/llms.txt','public/images/pet-wechat-qr.png',
            'public/models/threejs-samples/Fox.glb','public/models/threejs-samples/modern_city.glb',
            'scripts/build_world_load_cost.js','scripts/release-upgrade.js'}
        for d in TREES:
            for f in (ROOT/d).rglob('*'):
                if not f.is_file(): continue
                name=f.relative_to(ROOT).as_posix()
                if re.search(r'(\.bak|\.test\.|/(_bak|_tmp|backup|\.))',name,re.I): continue
                check(f.resolve().is_relative_to(ROOT) and f.suffix.lower() in
                    ('.sql','.js','.css','.svg','.png','.mjs','.html','.json','.txt','.wav','.glb','.md','.wasm','.map'),name)
                current.add(name)
        current.update(f.relative_to(ROOT).as_posix() for f in (ROOT/'public').glob('*.html') if not f.name.startswith('_'))
        current.update(s for s in names if s.startswith(('scripts/','tools/','docs/','public/images/')) and (ROOT/s).is_file())
        current.update(('docs/联邦家园奖励协议.md','docs/创世作品接入规范.md','docs/MCP管理中心.md','docs/MCP宠物互动.md',
                        'scripts/check-bilingual.js','scripts/test-world-language.js','scripts/test-language-preferences.js',
                        'scripts/test-portal-localization.js','scripts/test-translation-panel.js','scripts/test-translation-routes.js',
                        'scripts/test-mcp-translations.js','scripts/test-library-localization.js',
                        'scripts/test-pet-localization.js','scripts/test-reward-localization.js'))
        current-=SKIP
        for file in ('src/services/homeDelivery.js','src/services/federatedHome.js','src/services/rewardTransfer.js',
                     'src/services/legacyLiveBag.js','src/services/legacyBagCopies.js',
                     'src/services/legacyInventoryView.js','src/services/federationTravel.js',
                     'src/installer/page.html','docs/联邦家园奖励协议.md'):
            check(file in current and (ROOT/file).is_file(), '家园奖励发布文件缺失 '+file)
        check(not {s for s in names-SKIP-current if s.startswith(('src/','public/js/','public/css/','database/migrations/'))},'有删除的程序文件，升级包需处理')
        custom=sql_files(old)
        # 新世界从空索引开始，升级绝不覆盖各站点的模型索引。
        indexes={'public/models/world-load-cost.json':'{"v":1,"dirs":[],"files":[]}\n',
                 'public/models/uploaded/lod-heavy.json':'{"version":1,"models":{}}\n'}
        custom.update(indexes)
        attr='public/models/threejs-samples/attribution.txt'
        custom[attr]=text(attr).split('zhanguan.glb')[0].strip()+'\n'
        custom['database/README-先读我.txt']='新站请使用 /install，向导会在空库中执行 00_init_all.sql。老站只能按升级说明操作，禁止导入初始化文件。\n'
        custom['部署说明.md']=text('scripts/release-install.md').replace('@VERSION@',version)
        custom['升级说明.md']=text('scripts/release-update.md').replace('@VERSION@',version)
        custom['README_CN.md']=f"""# 创世 Genesis · {version}

把创世装在自己的电脑或服务器上，和 AI 一起搭建属于你的 3D 虚拟世界。
可以邀请朋友和智能体进入同一个世界，布置场景，设置 NPC 和宠物，也可以接入独立的互动作品。

跨世界领取的物品归注册家园。发放站立即投递并保留原券，旧站兼容范围见[联邦家园奖励协议](docs/联邦家园奖励协议.md)。

首次使用请看[部署说明](部署说明.md)。管理员密码由你在安装向导中设置。
已有世界请使用同版本升级包，按[升级说明](升级说明.md)保留原有数据。

[MCP 使用提示词](docs/MCP使用提示词.md) · [作品接入规范](docs/创世作品接入规范.md) · [项目主页](https://github.com/miduo100/3d-virtual-world)
"""
        custom['README.md']=f"""# Genesis · {version}

Host your own 3D world on a PC or server. Build scenes with AI, bring in pets and NPCs,
and invite people and AI agents to explore your world together.

Rewards go to the player's original home world. The issuing world keeps a local copy and retries delivery if offline. See the [home reward protocol](docs/联邦家园奖励协议.md) for older worlds.

Read the [installation guide](部署说明.md) for a new world and set your own administrator credentials.
For an existing world, use the separate update archive and [upgrade guide](升级说明.md).

[中文说明](README_CN.md) · [Project](https://github.com/miduo100/3d-virtual-world)
"""
        for name in ('docs/MCP使用提示词.md','docs/MCP能做什么.md'):
            if name in current: custom[name]=text(name).replace('localhost:3010','localhost:3002')
        # 升级不写入本机配置、上传文件、样板数据、依赖或站点自定义说明。
        exclude={'database/00_init_all.sql','database/README-先读我.txt','部署说明.md','README_CN.md','README.md'}
        upgrade=(current|set(custom))-exclude-set(indexes)
        for path,entries in [(full,(names|current|set(custom))-SKIP),(patch,upgrade)]:
            with zipfile.ZipFile(path,'x',compression=zipfile.ZIP_DEFLATED,compresslevel=5) as z:
                for name in sorted(entries):
                    check(name not in ('.env','db_export.sql') and '..' not in Path(name).parts and not name.startswith('/'),name)
                    if name in custom: data=custom[name].encode()
                    elif name in current: data=read(name)
                    else: data=old.read(name)
                    info=zipfile.ZipInfo(name,(int(version[:4]),int(version[4:6]),int(version[6:8]),0,0,0))
                    info.compress_type=zipfile.ZIP_DEFLATED
                    info.external_attr=old.getinfo(name).external_attr if name in names else (0o100644<<16)
                    z.writestr(info,data)
            with zipfile.ZipFile(path) as z: check(z.testzip() is None,str(path))
            print(path.name,len(entries),path.stat().st_size,sha(path),flush=True)
    # 对外的可选手工导入文件单独输出，升级 ZIP 不能带入全量 SQL。
    export=out/'db_export.sql'
    with export.open('xb') as f:
        f.write(custom[TEMPLATE].encode('utf8'))
    with zipfile.ZipFile(full) as z:
        check(z.read(TEMPLATE)==export.read_bytes()==read(TEMPLATE)==read('db_export.sql'),'全量模板不一致')
    (out/'SHA256SUMS.txt').write_text(''.join(f'{sha(p)}  {p.name}\n' for p in (full,patch,export)),encoding='utf8')
if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--base',type=Path,required=True)
    p.add_argument('--out',type=Path,required=True)
    p.add_argument('--version',required=True)
    a=p.parse_args()
    build(a.base,a.out,a.version)
