"""生成新站 SQL。只读源码，不连接数据库。默认检查，--write 刷新两个入口。"""
import argparse
import os
import re
import tempfile
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[1]
TEMPLATE = 'database/00_init_all.sql'
EXPORT = 'db_export.sql'
HEADER = '-- Genesis install template / fresh databases only'
BEGIN = '-- BEGIN GENERATED INSTALL MIGRATIONS'
END = '-- END GENERATED INSTALL MIGRATIONS'
ORDER = ('add_federation_travel', 'add_federation_delivery',
         'add_world_pickups', 'add_scene_reward_total_cap', '20261226_pets',
         '20261230_pet_sound_profile', '20270101_pet_profiles', 'add_localization', 'add_mcp_admin',
         'add_monster_management', 'add_custom_npc_studio')
PORTAL = 'add_portal_localization'
RELEASE_MIGRATIONS = {n+'.sql' for n in (*ORDER, PORTAL)}

# 在新站和停服升级时只向前校正序列，避免第一次保存配置时碰到预置记录的编号。
SEQUENCES = """DO $align_ids$
DECLARE
  tab text;
  seq regclass;
  highest bigint;
  current_id bigint;
  called boolean;
BEGIN
  FOREACH tab IN ARRAY ARRAY['admin_users','game_config','system_config','ui_controls'] LOOP
    seq := pg_get_serial_sequence('public.' || tab, 'id')::regclass;
    IF seq IS NULL THEN CONTINUE; END IF;
    EXECUTE format('SELECT max(id) FROM public.%I', tab) INTO highest;
    EXECUTE format('SELECT last_value, is_called FROM %s', seq) INTO current_id, called;
    IF current_id < highest OR (current_id = highest AND NOT called) THEN
      PERFORM setval(seq, highest, true);
    END IF;
  END LOOP;
END $align_ids$;
"""

def require(ok, message):
    if not ok:
        raise ValueError(message)

def migration_sql(root):
    directory = root / 'database/migrations'
    sections = ['SET search_path = public;']
    for name in (*ORDER, PORTAL):
        path = directory / (name+'.sql')
        sql = path.read_text('utf-8-sig').strip()
        if name == PORTAL:
            # 翻译回填只由站长主动执行，不把 UPDATE 或嵌套事务拼进新装 SQL。
            match = re.search(r'(?ims)^BEGIN;\s*(ALTER TABLE portals\b[^;]+;)\s*UPDATE portals\b', sql)
            require(match, '传送门迁移结构变化，请核对建列和回填逻辑')
            sql = match[1]
        require(not re.search(r'(?im)^\s*(BEGIN|COMMIT|ROLLBACK)\s*;',sql), path.name+' 含独立事务')
        sections.append('-- database/migrations/'+path.name+'\n'+sql)
    sections.append(SEQUENCES)
    delta = '\n\n'.join(sections)
    # 新装和升级共用这些迁移。漏掉任一张表都不能发布家园奖励功能。
    for table in ('federation_arrivals', 'federation_home_sessions', 'federation_reward_outbox',
                  'federation_reward_receipts', 'federation_legacy_bag_items', 'federation_activity_homes'):
        require(re.search(r'(?im)^\s*CREATE TABLE IF NOT EXISTS\s+' + table + r'\s*\(', delta),
                '家园奖励迁移缺少数据表 ' + table)
    return delta

def validate(sql):
    require(sql.startswith(HEADER+'\n'), '只允许从受维护的全新安装模板生成，禁止导出业务库')
    require('-----BEGIN PRIVATE KEY-----' not in sql and 'admin123456' not in sql, '发现不适合发布的凭据')
    require(not re.search(r'(?im)^\s*COPY\s+',sql), '发布模板不应包含 COPY 数据段')
    allowed = {'admin_users','system_config','game_config','character_templates','animation_library',
               'ui_controls','world_rules','mcp_trust_events'}
    for name in re.findall(r'(?im)^\s*INSERT\s+INTO\s+(?:public\.)?"?(\w+)', sql):
        require(name in allowed,'需要复核种子表 '+name)
    # 当前配置按每行一条写入，格式变化时必须重新核对，不能默默略过。
    for line in sql.splitlines():
        if not re.match(r'(?i)^\s*INSERT INTO (?:public\.)?system_config\b',line):
            continue
        item = re.search(r"\bVALUES\s*\(\d+,\s*'([^']+)',\s*('(?:[^']|'')*'|NULL)\s*,",line)
        require(item,'无法检查初始化配置格式')
        if re.search(r'(?i)(api_key|access_key|private_key|secret|token|password|credential)(?:$|_)',item[1]):
            require(item[2] in ("''",'NULL'), '发布配置不能带有密钥 '+item[1])
    require(sql.count('INSERT INTO public.admin_users ') == 1, '检查管理员占位记录')

def render(root=PROJECT):
    source = (root / TEMPLATE).read_text('utf-8-sig')
    require(source.count(BEGIN)==source.count(END)==1 and source.rstrip().endswith(END),
            '请保留模板末尾的自动生成标记')
    delta = migration_sql(root)
    sql = source.split(BEGIN)[0].rstrip()+'\n\n'+BEGIN+'\n'+delta+END+'\n'
    validate(sql)
    return sql, '-- Apply only to existing worlds, in one transaction.\n'+delta

def sync(root=PROJECT, *, write=False):
    sql, upgrade = render(root)
    changed = []
    for name in (TEMPLATE, EXPORT):
        path = root/name
        require(not path.is_symlink() and path.resolve().is_relative_to(root.resolve()), '非法输出路径 '+name)
        current = path.read_text('utf-8-sig') if path.exists() else None
        if current == sql and (not write or path.read_bytes() == sql.encode('utf8')):
            continue
        if write and current is not None:
            require(current.startswith(HEADER+'\n'), '拒绝覆盖未标记的 SQL，请先移走并备份 '+name)
        changed.append(path)
    require(write or not changed, '模板未同步，请运行 python scripts/sync_install_sql.py --write')
    for path in changed:
        with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as handle:
            handle.write(sql.encode('utf8'))
        try:
            os.chmod(handle.name, 0o644)
            os.replace(handle.name,path)
        finally:
            Path(handle.name).unlink(missing_ok=True)
    return sql, upgrade

if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    choice=cli.add_mutually_exclusive_group()
    choice.add_argument('--write',action='store_true',help='按迁移顺序更新全量模板，生成 db_export.sql')
    choice.add_argument('--check',action='store_true',help='仅检查，不改动文件')
    sync(write=cli.parse_args().write)
    print('SQL OK: '+TEMPLATE+' = '+EXPORT)
