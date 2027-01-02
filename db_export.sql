-- Genesis install template / fresh databases only
-- 创世 · 新站建库模板。维护 database/00_init_all.sql 的手写部分和 database/migrations。
-- 运行 python scripts/sync_install_sql.py --write 刷新末尾迁移段和 db_export.sql。
-- 新站优先用 /install。手工导入时仅对空库执行其中一个 SQL 文件，再用向导复用该库。
-- 已有站点请备份后按升级包说明操作，切勿导入本文件。
-- 管理员只有占位哈希，账号密码和世界身份由安装向导设置。不含用户数据或第三方凭据。

DO $fresh_only$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname='public') THEN
    RAISE EXCEPTION 'Genesis requires an empty database. Use the upgrade package for existing worlds.';
  END IF;
END $fresh_only$;

-- PostgreSQL database dump
--


-- Dumped from database version 18.1
-- Dumped by pg_dump version 18.1

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: pgcrypto; Type: EXTENSION; Schema: -; Owner: -
--

-- pgcrypto 只是老库遗留：本程序只用 gen_random_uuid()，而它在 PostgreSQL 13+ 是内置的，
-- 代码里的 sha256 都是 Node 侧算的，SQL 里没有任何 digest/crypt 调用。
-- 这里包一层容错：宝塔建库给的用户通常没有 CREATE EXTENSION 权限，不该因为一句扩展就整个安装失败。
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE '[install] 跳过 pgcrypto 扩展（PostgreSQL 13+ 已内置 gen_random_uuid，不影响后续）：%', SQLERRM;
END $$;


--
-- Name: EXTENSION pgcrypto; Type: COMMENT; Schema: -; Owner: -
--

-- 扩展没建成功时这句会报 `extension "pgcrypto" does not exist`，而扩展注释本身没有任何功能作用，
-- 所以直接跳过（保留原句备查）。
-- COMMENT ON EXTENSION pgcrypto IS 'cryptographic functions';


--
-- Name: cleanup_old_login_attempts(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cleanup_old_login_attempts(days_to_keep integer DEFAULT 90) RETURNS integer
    LANGUAGE plpgsql
    AS $$
DECLARE
  deleted_count INTEGER;
BEGIN
  DELETE FROM login_attempts
  WHERE created_at < NOW() - (days_to_keep || ' days')::INTERVAL;
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;


--
-- Name: search_models_by_tags(text[], character varying, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.search_models_by_tags(search_tags text[], search_category character varying DEFAULT NULL::character varying, limit_count integer DEFAULT 20) RETURNS TABLE(source character varying, model_id text, name character varying, description text, tags text[], category character varying, match_score integer)
    LANGUAGE plpgsql
    AS $$
BEGIN
  RETURN QUERY
  SELECT
    v.source,
    v.model_id,
    v.name,
    v.description,
    v.tags,
    v.category,
    (SELECT COUNT(*) FROM unnest(v.tags) tag WHERE tag = ANY(search_tags))::INTEGER as match_score
  FROM v_all_models v
  WHERE
    (search_category IS NULL OR v.category = search_category)
    AND v.tags && search_tags
  ORDER BY match_score DESC, v.created_at DESC
  LIMIT limit_count;
END;
$$;


--
-- Name: update_ai_scenes_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_ai_scenes_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$;


--
-- Name: update_scene_3dgs_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_scene_3dgs_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$;


--
-- Name: update_tag_usage_count(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_tag_usage_count() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'INSERT' OR TG_OP = 'UPDATE' THEN
    UPDATE model_tags
    SET usage_count = usage_count + 1
    WHERE name = ANY(NEW.tags);
  END IF;

  IF TG_OP = 'UPDATE' OR TG_OP = 'DELETE' THEN
    UPDATE model_tags
    SET usage_count = GREATEST(0, usage_count - 1)
    WHERE name = ANY(OLD.tags);
  END IF;

  RETURN NEW;
END;
$$;


--
-- Name: update_ui_controls_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_ui_controls_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: account_lockouts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.account_lockouts (
    id integer NOT NULL,
    username character varying(100) NOT NULL,
    target_type character varying(20) DEFAULT 'user'::character varying NOT NULL,
    locked_by character varying(20) DEFAULT 'auto'::character varying NOT NULL,
    reason character varying(500),
    locked_at timestamp without time zone DEFAULT now() NOT NULL,
    unlock_at timestamp without time zone,
    unlocked_by character varying(100),
    unlocked_at timestamp without time zone,
    ip_address character varying(45)
);


--
-- Name: account_lockouts_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.account_lockouts_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: account_lockouts_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.account_lockouts_id_seq OWNED BY public.account_lockouts.id;


--
-- Name: ad_slots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ad_slots (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(200) NOT NULL,
    renter_name character varying(200),
    "position" jsonb DEFAULT '{"x": 0, "y": 0, "z": 0}'::jsonb NOT NULL,
    rotation jsonb DEFAULT '{"x": 0, "y": 0, "z": 0}'::jsonb NOT NULL,
    scale jsonb DEFAULT '{"x": 1, "y": 1, "z": 1}'::jsonb NOT NULL,
    model_url character varying(500),
    trigger_type character varying(20) DEFAULT 'link'::character varying NOT NULL,
    target_url character varying(500),
    target_world_url character varying(500),
    target_world_name character varying(200),
    rent_start timestamp without time zone,
    rent_end timestamp without time zone,
    is_active boolean DEFAULT true,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    portal_type character varying(20) DEFAULT 'link'::character varying,
    target_world_id character varying(255),
    deep_link text
);


--
-- Name: admin_action_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.admin_action_logs (
    id integer NOT NULL,
    admin_user_id integer,
    action character varying(100) NOT NULL,
    resource character varying(100),
    resource_id character varying(100),
    details text,
    ip_address character varying(50),
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: admin_action_logs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.admin_action_logs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: admin_action_logs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.admin_action_logs_id_seq OWNED BY public.admin_action_logs.id;


--
-- Name: admin_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.admin_sessions (
    id integer NOT NULL,
    admin_user_id integer,
    token_hash character varying(255) NOT NULL,
    ip_address character varying(50),
    user_agent text,
    expires_at timestamp without time zone NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: admin_sessions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.admin_sessions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: admin_sessions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.admin_sessions_id_seq OWNED BY public.admin_sessions.id;


--
-- Name: admin_users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.admin_users (
    id integer NOT NULL,
    username character varying(50) NOT NULL,
    password_hash character varying(255) NOT NULL,
    email character varying(100),
    full_name character varying(100),
    is_active boolean DEFAULT true,
    last_login_at timestamp without time zone,
    last_login_ip character varying(50),
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    role character varying(20) DEFAULT 'admin'::character varying
);


--
-- Name: admin_users_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.admin_users_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: admin_users_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.admin_users_id_seq OWNED BY public.admin_users.id;


--
-- Name: agent_api_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_api_keys (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    agent_id uuid NOT NULL,
    key_hash text NOT NULL,
    key_prefix character varying(20) NOT NULL,
    status character varying(20) DEFAULT 'active'::character varying NOT NULL,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_at timestamp with time zone
);


--
-- Name: agent_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    agent_id uuid NOT NULL,
    world_id text,
    jti character varying(64) NOT NULL,
    issued_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    last_seen timestamp with time zone,
    current_position jsonb,
    status character varying(20) DEFAULT 'active'::character varying NOT NULL,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: agent_transient_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_transient_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    jti character varying(64) NOT NULL,
    source_world_id character varying(64) NOT NULL,
    source_world_name character varying(255),
    source_world_url text,
    agent_id character varying(64) NOT NULL,
    agent_name character varying(100) NOT NULL,
    avatar_config jsonb DEFAULT '{}'::jsonb,
    home_world_url text,
    initial_position jsonb,
    issued_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    last_seen timestamp with time zone,
    current_position jsonb,
    status character varying(20) DEFAULT 'active'::character varying NOT NULL,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: agents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agents (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(100) NOT NULL,
    description text,
    status character varying(20) DEFAULT 'active'::character varying NOT NULL,
    home_world_url text,
    avatar_config jsonb DEFAULT '{}'::jsonb,
    can_teleport boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    push_tier character varying(20) DEFAULT 'inherit'::character varying NOT NULL,
    CONSTRAINT agents_push_tier_check CHECK (((push_tier)::text = ANY ((ARRAY['inherit'::character varying, 'eco'::character varying, 'standard'::character varying, 'realtime'::character varying])::text[])))
);


--
-- Name: ai_call_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_call_log (
    id bigint NOT NULL,
    purpose character varying(40),
    provider_id integer,
    provider_name character varying(100),
    adapter character varying(30),
    model character varying(160),
    caller character varying(120),
    ok boolean DEFAULT true NOT NULL,
    error_code character varying(60),
    error_message character varying(400),
    input_tokens integer DEFAULT 0 NOT NULL,
    output_tokens integer DEFAULT 0 NOT NULL,
    total_tokens integer DEFAULT 0 NOT NULL,
    latency_ms integer DEFAULT 0 NOT NULL,
    attempts smallint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    mission_id uuid,
    region_key character varying(60),
    context_meta jsonb
);


--
-- Name: TABLE ai_call_log; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.ai_call_log IS 'LLM 调用账本（只存元数据与 token 数，绝不存密钥与 prompt 全文）';


--
-- Name: COLUMN ai_call_log.purpose; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.ai_call_log.purpose IS '调用用途，决定预算与降级策略';


--
-- Name: COLUMN ai_call_log.adapter; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.ai_call_log.adapter IS 'wire format 适配器名，决定报文结构';


--
-- Name: COLUMN ai_call_log.attempts; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.ai_call_log.attempts IS '实际发出的请求次数（429/5xx 会 >1）';


--
-- Name: ai_call_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ai_call_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ai_call_log_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ai_call_log_id_seq OWNED BY public.ai_call_log.id;


--
-- Name: ai_generated_scenes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_generated_scenes (
    id integer NOT NULL,
    scene_name character varying(255) NOT NULL,
    description text NOT NULL,
    scene_type character varying(50),
    scene_config jsonb NOT NULL,
    layout_data jsonb NOT NULL,
    object_count integer DEFAULT 0,
    ai_provider character varying(50),
    user_id integer,
    is_public boolean DEFAULT false,
    view_count integer DEFAULT 0,
    thumbnail_url character varying(500),
    tags text[],
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: ai_generated_scenes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ai_generated_scenes_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ai_generated_scenes_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ai_generated_scenes_id_seq OWNED BY public.ai_generated_scenes.id;


--
-- Name: ai_provider_audit_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_provider_audit_log (
    id integer NOT NULL,
    provider_id integer,
    action character varying(50) NOT NULL,
    config_key character varying(200),
    old_value text,
    new_value text,
    changed_by integer,
    ip_address inet,
    changed_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: ai_provider_audit_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ai_provider_audit_log_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ai_provider_audit_log_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ai_provider_audit_log_id_seq OWNED BY public.ai_provider_audit_log.id;


--
-- Name: ai_provider_configs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_provider_configs (
    id integer NOT NULL,
    provider_id integer,
    config_key character varying(200) NOT NULL,
    config_value text,
    is_sensitive boolean DEFAULT false,
    display_order integer DEFAULT 0,
    updated_by integer,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: ai_provider_configs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ai_provider_configs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ai_provider_configs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ai_provider_configs_id_seq OWNED BY public.ai_provider_configs.id;


--
-- Name: ai_providers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_providers (
    id integer NOT NULL,
    provider_name character varying(100) NOT NULL,
    display_name character varying(200) NOT NULL,
    provider_type character varying(50) NOT NULL,
    is_enabled boolean DEFAULT false,
    is_default boolean DEFAULT false,
    config_schema jsonb,
    icon_url text,
    description text,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: ai_providers_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ai_providers_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ai_providers_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ai_providers_id_seq OWNED BY public.ai_providers.id;


--
-- Name: ai_scene_favorites; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_scene_favorites (
    id integer NOT NULL,
    scene_id integer,
    user_id integer NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: ai_scene_favorites_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ai_scene_favorites_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ai_scene_favorites_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ai_scene_favorites_id_seq OWNED BY public.ai_scene_favorites.id;


--
-- Name: animation_library; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.animation_library (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(100) NOT NULL,
    anim_key character varying(50) NOT NULL,
    glb_url text NOT NULL,
    glb_hash text,
    label character varying(100),
    description text,
    is_active boolean DEFAULT true,
    sort_order integer DEFAULT 0,
    created_by_admin_id integer,
    created_by_name character varying(100),
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    platform character varying(50),
    platform_name character varying(100),
    sound_url text,
    sound_name character varying(255)
);


--
-- Name: bone_mappings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bone_mappings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    template_id character varying(100) NOT NULL,
    source_bone_name character varying(100) NOT NULL,
    target_bone_name character varying(100) NOT NULL,
    confidence_score double precision DEFAULT 1.0,
    auto_mapped boolean DEFAULT true,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: buildings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.buildings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    plot_id uuid NOT NULL,
    building_name character varying(100),
    model_url character varying(255),
    "position" jsonb,
    rotation jsonb,
    scale jsonb DEFAULT '{"x": 1, "y": 1, "z": 1}'::jsonb,
    assets jsonb DEFAULT '[]'::jsonb,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    tags text[] DEFAULT '{}'::text[],
    category character varying(50) DEFAULT 'ai_generated'::character varying,
    auto_tags jsonb DEFAULT '{}'::jsonb
);


--
-- Name: character_appearance; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.character_appearance (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    character_id uuid NOT NULL,
    face_brows character varying(255),
    face_glasses character varying(255),
    face_nose character varying(255),
    face_skin character varying(255),
    face_ears character varying(255),
    face_mouth character varying(255),
    face_beard character varying(255),
    face_jaw character varying(255),
    hair character varying(255),
    top_wear character varying(255),
    bottom_wear character varying(255),
    shoes character varying(255),
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: character_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.character_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(100) NOT NULL,
    description text,
    glb_url text,
    glb_hash text,
    thumbnail_url text,
    access_level character varying(20) DEFAULT 'public'::character varying,
    character_role character varying(20) DEFAULT 'player'::character varying,
    is_active boolean DEFAULT true,
    is_default boolean DEFAULT false,
    sort_order integer DEFAULT 0,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    created_by_admin_id integer,
    created_by_name character varying(100),
    anim_walk_url text,
    anim_run_url text,
    anim_jump_url text,
    anim_attack1_url text,
    anim_hit_url text,
    anim_death_url text,
    anim_attack2_url text,
    anim_attack3_url text,
    anim_idle_url text,
    anim_turn_left_url text,
    anim_turn_right_url text,
    anim_attack_stab_url text,
    anim_attack_slash_url text,
    anim_attack_swing_url text,
    anim_attack_uppercut_url text,
    anim_sheath_url text,
    anim_draw_sword_url text,
    anim_set jsonb DEFAULT '{}'::jsonb,
    weapon_id uuid,
    weapon_config jsonb DEFAULT '{}'::jsonb,
    bone_map jsonb DEFAULT '{}'::jsonb,
    anim_sounds jsonb DEFAULT '{}'::jsonb,
    weapon_sounds jsonb DEFAULT '{}'::jsonb,
    is_federated boolean DEFAULT false,
    source_world_id character varying(100),
    source_template_id character varying(100),
    resource_urls jsonb DEFAULT '{}'::jsonb,
    anim_adapt jsonb DEFAULT '{}'::jsonb,
    last_sync_time timestamp without time zone,
    fit_config jsonb DEFAULT '{}'::jsonb,
    calibration_config jsonb DEFAULT '{}'::jsonb,
    weapon_socket_config jsonb DEFAULT '{}'::jsonb,
    bone_mapping_config jsonb DEFAULT '{}'::jsonb,
    is_calibrated boolean DEFAULT false,
    calibrated_at timestamp without time zone,
    calibration_version integer DEFAULT 1,
    model_source_platform character varying(30) DEFAULT NULL::character varying,
    selected_anim_platform character varying(50) DEFAULT NULL::character varying,
    anim_mode character varying(20) DEFAULT 'custom'::character varying
);


--
-- Name: COLUMN character_templates.selected_anim_platform; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.character_templates.selected_anim_platform IS '模板选择的动作库平台: mixamo/hunyuan3d/makehuman/other/NULL';


--
-- Name: COLUMN character_templates.anim_mode; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.character_templates.anim_mode IS '动作模式: platform(使用平台动作) 或 custom(使用自定义动作)';


--
-- Name: characters; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.characters (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name character varying(100),
    level integer DEFAULT 1,
    health integer DEFAULT 100,
    max_health integer DEFAULT 100,
    attack_power integer DEFAULT 10,
    defense integer DEFAULT 5,
    experience integer DEFAULT 0,
    "position" jsonb DEFAULT '{"x": 0, "y": 0, "z": 0}'::jsonb,
    respawn_point jsonb DEFAULT '{"x": 0, "y": 0, "z": 0}'::jsonb,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    last_position jsonb,
    last_online timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    realname character varying(100),
    bio text
);


--
-- Name: config_audit_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.config_audit_log (
    id integer NOT NULL,
    config_key character varying(255) NOT NULL,
    old_value text,
    new_value text,
    changed_by integer,
    changed_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    ip_address character varying(45)
);


--
-- Name: COLUMN config_audit_log.changed_by; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.config_audit_log.changed_by IS '操作管理员 admin_users.id（configService 写入 userId）';


--
-- Name: config_audit_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.config_audit_log_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: config_audit_log_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.config_audit_log_id_seq OWNED BY public.config_audit_log.id;


--
-- Name: custom_npcs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.custom_npcs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(100) NOT NULL,
    avatar_emoji character varying(10) DEFAULT '🤖'::character varying,
    description text,
    world_name character varying(100),
    tag character varying(100),
    "position" jsonb DEFAULT '{"x": 0, "y": 0, "z": 0}'::jsonb,
    ai_provider character varying(50),
    ai_model character varying(200),
    ai_endpoint text,
    ai_key text,
    system_prompt text,
    shape_code text,
    shape_desc text,
    detect_range integer DEFAULT 10,
    approach_range integer DEFAULT 5,
    greeting text,
    farewell text,
    greet_trigger character varying(20) DEFAULT 'approach'::character varying,
    is_active boolean DEFAULT true,
    roam boolean DEFAULT false,
    face_player boolean DEFAULT true,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    created_by character varying(100)
);


--
-- Name: equipment; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.equipment (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    character_id uuid NOT NULL,
    equipment_type character varying(50),
    equipment_name character varying(100),
    model_url character varying(255),
    glow boolean DEFAULT false,
    stats jsonb,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: federation_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.federation_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid,
    source_world_id character varying(100) NOT NULL,
    source_template_id character varying(100) NOT NULL,
    local_template_id character varying(100) NOT NULL,
    template_data jsonb,
    resource_urls jsonb DEFAULT '{}'::jsonb,
    bone_map jsonb DEFAULT '{}'::jsonb,
    anim_adapt jsonb DEFAULT '{}'::jsonb,
    is_active boolean DEFAULT false,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    category character varying(50)
);


--
-- Name: gallery_configs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.gallery_configs (
    id integer NOT NULL,
    name character varying(255) DEFAULT '默认配置'::character varying,
    start_x double precision DEFAULT 193,
    start_y double precision DEFAULT 1,
    start_z double precision DEFAULT 918,
    matrix_width double precision DEFAULT 20,
    buffer_rate double precision DEFAULT 0.2,
    row_spacing double precision DEFAULT 4,
    col_spacing double precision DEFAULT 1.5,
    max_photo_width double precision DEFAULT 5,
    max_photo_height double precision DEFAULT 4,
    sort_by character varying(50) DEFAULT 'exif_date_desc'::character varying,
    folder_gap double precision DEFAULT 8,
    jitter double precision DEFAULT 0.3,
    is_active boolean DEFAULT false,
    total_photos integer DEFAULT 0,
    total_videos integer DEFAULT 0,
    created_at timestamp without time zone DEFAULT now(),
    updated_at timestamp without time zone DEFAULT now()
);


--
-- Name: gallery_configs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.gallery_configs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: gallery_configs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.gallery_configs_id_seq OWNED BY public.gallery_configs.id;


--
-- Name: gallery_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.gallery_items (
    id integer NOT NULL,
    config_id integer NOT NULL,
    folder_name character varying(255),
    file_name character varying(255) NOT NULL,
    file_path character varying(500) NOT NULL,
    file_type character varying(50) NOT NULL,
    photo_date timestamp without time zone,
    pos_x double precision DEFAULT 0,
    pos_y double precision DEFAULT 1,
    pos_z double precision DEFAULT 0,
    width double precision DEFAULT 2,
    height double precision DEFAULT 1.5,
    rot_y double precision DEFAULT 0,
    sort_order integer DEFAULT 0,
    is_folder_marker boolean DEFAULT false,
    created_at timestamp without time zone DEFAULT now()
);


--
-- Name: gallery_items_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.gallery_items_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: gallery_items_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.gallery_items_id_seq OWNED BY public.gallery_items.id;


--
-- Name: game_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.game_config (
    id integer NOT NULL,
    config_key character varying(255) NOT NULL,
    config_value text,
    description text,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: game_config_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.game_config_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: game_config_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.game_config_id_seq OWNED BY public.game_config.id;


--
-- Name: generated_buildings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.generated_buildings (
    id integer NOT NULL,
    user_id integer,
    name character varying(255) NOT NULL,
    description text,
    image_path character varying(500),
    prompt text,
    task_id character varying(255) NOT NULL,
    status character varying(50) DEFAULT 'processing'::character varying,
    model_url text,
    thumbnail_url text,
    local_path character varying(500),
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    completed_at timestamp without time zone,
    tags text[],
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT valid_status CHECK (((status)::text = ANY ((ARRAY['processing'::character varying, 'completed'::character varying, 'failed'::character varying])::text[])))
);


--
-- Name: generated_buildings_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.generated_buildings_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: generated_buildings_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.generated_buildings_id_seq OWNED BY public.generated_buildings.id;


--
-- Name: geometry_buildings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.geometry_buildings (
    id integer NOT NULL,
    user_id integer NOT NULL,
    name character varying(255) NOT NULL,
    template_id character varying(100) NOT NULL,
    geometry_data jsonb NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    tags text[] DEFAULT '{}'::text[],
    category character varying(50) DEFAULT 'building'::character varying,
    description text,
    auto_tags jsonb DEFAULT '{}'::jsonb,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: geometry_buildings_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.geometry_buildings_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: geometry_buildings_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.geometry_buildings_id_seq OWNED BY public.geometry_buildings.id;


--
-- Name: login_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.login_attempts (
    id integer NOT NULL,
    username character varying(100) NOT NULL,
    ip_address character varying(45) NOT NULL,
    target_type character varying(20) DEFAULT 'user'::character varying NOT NULL,
    success boolean DEFAULT false NOT NULL,
    reason character varying(200),
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: login_attempts_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.login_attempts_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: login_attempts_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.login_attempts_id_seq OWNED BY public.login_attempts.id;


--
-- Name: maintenance_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.maintenance_logs (
    id integer NOT NULL,
    script_id character varying(80) NOT NULL,
    script_label character varying(200),
    category character varying(50) DEFAULT 'cleanup'::character varying,
    status character varying(20) DEFAULT 'running'::character varying NOT NULL,
    result_summary text,
    result_detail text,
    affected_rows integer DEFAULT 0,
    error_message text,
    executed_by character varying(100) DEFAULT 'admin'::character varying,
    started_at timestamp without time zone DEFAULT now(),
    finished_at timestamp without time zone
);


--
-- Name: maintenance_logs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.maintenance_logs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: maintenance_logs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.maintenance_logs_id_seq OWNED BY public.maintenance_logs.id;


--
-- Name: model_bounds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.model_bounds (
    path text NOT NULL,
    unit_radius real NOT NULL,
    source character varying(20) DEFAULT 'runtime'::character varying,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: TABLE model_bounds; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.model_bounds IS '模型文件单位尺度半径，用于未加载对象按模型边缘做距离判定';


--
-- Name: COLUMN model_bounds.unit_radius; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.model_bounds.unit_radius IS 'scale=1 时的水平半径（米）；实际半径 = unit_radius × scale_x';


--
-- Name: model_tags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.model_tags (
    id integer NOT NULL,
    name character varying(100) NOT NULL,
    category character varying(50) NOT NULL,
    description text,
    parent_tag_id integer,
    usage_count integer DEFAULT 0,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: model_tags_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.model_tags_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: model_tags_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.model_tags_id_seq OWNED BY public.model_tags.id;


--
-- Name: monster_drops; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.monster_drops (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    item_name character varying(100),
    rarity character varying(20),
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: monsters; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.monsters (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    monster_type character varying(50),
    spawn_position jsonb NOT NULL,
    health integer DEFAULT 50,
    max_health integer DEFAULT 50,
    attack_power integer DEFAULT 8,
    reward_exp integer DEFAULT 10,
    drop_rate numeric(3,2) DEFAULT 0.3,
    is_active boolean DEFAULT true,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    geometry_type character varying(50) DEFAULT 'slime'::character varying,
    geometry_color character varying(20) DEFAULT '#44ff88'::character varying,
    defense integer DEFAULT 0,
    level integer DEFAULT 1,
    move_speed double precision DEFAULT 2.0,
    aggro_range double precision DEFAULT 10.0,
    attack_range double precision DEFAULT 1.5,
    respawn_seconds integer DEFAULT 60,
    drop_expire_seconds integer DEFAULT 120,
    drop_pool_id uuid,
    drop_max_per_user integer DEFAULT 1,
    move_range double precision DEFAULT 10.0,
    patrol_mode character varying(20) DEFAULT 'random'::character varying,
    patrol_path jsonb
);


--
-- Name: npc_chat_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.npc_chat_history (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    npc_id uuid NOT NULL,
    player_id character varying(100),
    player_name character varying(100),
    role character varying(10) NOT NULL,
    content text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: npcs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.npcs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(100) NOT NULL,
    description text,
    model_url character varying(500),
    model_type character varying(20) DEFAULT 'glb'::character varying,
    avatar_emoji character varying(10) DEFAULT '🧑'::character varying,
    "position" jsonb DEFAULT '{"x": 0, "y": 0, "z": 0}'::jsonb,
    rotation jsonb DEFAULT '{"x": 0, "y": 0, "z": 0}'::jsonb,
    scale double precision DEFAULT 1.0,
    ai_provider character varying(50) DEFAULT 'qwen'::character varying,
    ai_model character varying(100),
    system_prompt text,
    personality jsonb DEFAULT '{"tags": [], "farewell": "", "greeting": ""}'::jsonb,
    behavior jsonb DEFAULT '{"auto_greet": true, "patrol_points": [], "greet_cooldown": 30, "idle_animation": "idle", "patrol_enabled": false, "talk_animation": "talk", "walk_animation": "walk", "approach_player": true, "detection_radius": 8, "approach_distance": 2.5}'::jsonb,
    memory_config jsonb DEFAULT '{"context_turns": 8, "remember_players": true}'::jsonb,
    is_active boolean DEFAULT true,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    shape_code text,
    shape_desc text
);


--
-- Name: object_transform_overrides; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.object_transform_overrides (
    object_id character varying(100) NOT NULL,
    position_x double precision DEFAULT 0,
    position_y double precision DEFAULT 0,
    position_z double precision DEFAULT 0,
    rotation_x double precision DEFAULT 0,
    rotation_y double precision DEFAULT 0,
    rotation_z double precision DEFAULT 0,
    scale_x double precision DEFAULT 1,
    scale_y double precision DEFAULT 1,
    scale_z double precision DEFAULT 1,
    object_name character varying(255),
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.orders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    buyer_id uuid NOT NULL,
    shop_item_id uuid NOT NULL,
    quantity integer DEFAULT 1,
    total_price numeric(10,2),
    status character varying(50) DEFAULT 'pending'::character varying,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    payment_reference character varying(100)
);


--
-- Name: part_libraries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.part_libraries (
    id integer NOT NULL,
    world_id character varying(100) DEFAULT 'default'::character varying NOT NULL,
    pack_key character varying(60) NOT NULL,
    display_name character varying(120) NOT NULL,
    style_family character varying(60),
    description text,
    source_type character varying(20) DEFAULT 'external_kit'::character varying NOT NULL,
    source_ref character varying(500),
    license_info jsonb,
    cover_image character varying(500),
    status character varying(20) DEFAULT 'pending_review'::character varying NOT NULL,
    reviewed_by integer,
    reviewed_at timestamp with time zone,
    priority smallint DEFAULT 100 NOT NULL,
    stats jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    prev_status character varying(20),
    deleted_at timestamp with time zone,
    source_path text
);


--
-- Name: TABLE part_libraries; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.part_libraries IS '零件库 = 风格基调包；每个 pack 一个子目录';


--
-- Name: COLUMN part_libraries.license_info; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.part_libraries.license_info IS '人工核验留痕：授权类型/作者/来源';


--
-- Name: COLUMN part_libraries.status; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.part_libraries.status IS 'pending_review（AI 隐身）| active | archived | rejected | deleted（回收站，可恢复；清空后不可恢复）';


--
-- Name: COLUMN part_libraries.prev_status; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.part_libraries.prev_status IS '软删除前的状态；恢复时回填（NULL=恢复为 active）';


--
-- Name: COLUMN part_libraries.deleted_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.part_libraries.deleted_at IS '进入回收站的时间；非 NULL 即在回收站内';


--
-- Name: COLUMN part_libraries.source_path; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.part_libraries.source_path IS '来源目录绝对路径（扫描通道填写）；与 pack_key 一起判定"同一个包"，避免同名不同包混库。NULL=早期数据';


--
-- Name: part_libraries_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.part_libraries_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: part_libraries_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.part_libraries_id_seq OWNED BY public.part_libraries.id;


--
-- Name: part_library_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.part_library_items (
    id bigint NOT NULL,
    library_id integer NOT NULL,
    model_id integer NOT NULL,
    part_key character varying(80) NOT NULL,
    part_role character varying(40) NOT NULL,
    part_subtype character varying(60),
    grid_w real,
    grid_h real,
    grid_d real,
    collidable boolean DEFAULT true NOT NULL,
    repeat_allowed boolean DEFAULT true NOT NULL,
    stack_rule character varying(20) DEFAULT 'none'::character varying NOT NULL,
    lod_policy character varying(20) DEFAULT 'auto'::character varying NOT NULL,
    thumbnail character varying(500),
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: TABLE part_library_items; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.part_library_items IS '零件清单：库 → 零件 → uploaded_models 记录';


--
-- Name: COLUMN part_library_items.grid_w; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.part_library_items.grid_w IS '模数宽度（从包围盒自动填），装配时用于网格对齐校验';


--
-- Name: COLUMN part_library_items.collidable; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.part_library_items.collidable IS '是否阻挡玩家（wall/door=true，window/trim=false）';


--
-- Name: COLUMN part_library_items.lod_policy; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.part_library_items.lod_policy IS 'never = 不生成 LOD 变体（面数低于门槛时自动设置）';


--
-- Name: part_library_items_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.part_library_items_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: part_library_items_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.part_library_items_id_seq OWNED BY public.part_library_items.id;


--
-- Name: password_reset_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.password_reset_tokens (
    id integer NOT NULL,
    user_id uuid NOT NULL,
    token_hash character varying(255) NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    used boolean DEFAULT false,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: password_reset_tokens_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.password_reset_tokens_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: password_reset_tokens_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.password_reset_tokens_id_seq OWNED BY public.password_reset_tokens.id;


--
-- Name: pending_trust_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pending_trust_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    world_id character varying(255) NOT NULL,
    world_name character varying(255) NOT NULL,
    world_url character varying(500) NOT NULL,
    public_key text NOT NULL,
    source_ip character varying(45),
    status character varying(20) DEFAULT 'pending'::character varying,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: TABLE pending_trust_requests; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.pending_trust_requests IS '待审批的联邦信任握手请求（当 trustRequiresApproval 开启时使用）';


--
-- Name: player_inventory; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.player_inventory (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    code_id uuid NOT NULL,
    acquired_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    is_used boolean DEFAULT false,
    used_at timestamp without time zone
);


--
-- Name: plots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.plots (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    owner_id uuid NOT NULL,
    "position" jsonb NOT NULL,
    size jsonb DEFAULT '{"depth": 10, "width": 10}'::jsonb,
    buildings jsonb DEFAULT '[]'::jsonb,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: portal_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.portal_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    portal_id uuid NOT NULL,
    character_id uuid NOT NULL,
    used_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: portals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.portals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(100) NOT NULL,
    description text,
    source_position jsonb NOT NULL,
    target_position jsonb NOT NULL,
    target_world_url character varying(255),
    portal_type character varying(50) DEFAULT 'local'::character varying,
    is_active boolean DEFAULT true,
    is_bidirectional boolean DEFAULT true,
    cooldown_seconds integer DEFAULT 0,
    required_level integer DEFAULT 1,
    created_by uuid,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    show_in_list boolean DEFAULT true
);


--
-- Name: COLUMN portals.created_by; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.portals.created_by IS '创建者 users.id（UUID；portal.js 写入 req.userId）';


--
-- Name: resource_references; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.resource_references (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    template_id character varying(100) NOT NULL,
    resource_type character varying(50) NOT NULL,
    resource_url text NOT NULL,
    resource_hash character varying(64),
    file_size integer,
    format character varying(20),
    quality_level character varying(20) DEFAULT 'high'::character varying,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: reward_codes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reward_codes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    pool_id uuid NOT NULL,
    code character varying(500) NOT NULL,
    reward_name character varying(200) NOT NULL,
    reward_desc text,
    platform_url character varying(500),
    is_claimed boolean DEFAULT false,
    claimed_by uuid,
    claimed_at timestamp without time zone,
    expires_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: reward_pools; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reward_pools (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    pool_name character varying(200) NOT NULL,
    description text,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: scene_3dgs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scene_3dgs (
    id integer NOT NULL,
    scene_name character varying(255) NOT NULL,
    description text,
    scene_type character varying(50) DEFAULT 'outdoor'::character varying,
    source_type character varying(50) DEFAULT 'upload'::character varying,
    rad_file_path character varying(500),
    rad_file_url character varying(500),
    file_size bigint DEFAULT 0,
    thumbnail_url character varying(500),
    splat_count integer DEFAULT 0,
    lod_levels integer DEFAULT 8,
    is_public boolean DEFAULT true,
    view_count integer DEFAULT 0,
    tags text[] DEFAULT '{}'::text[],
    created_by integer,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: scene_3dgs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.scene_3dgs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: scene_3dgs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.scene_3dgs_id_seq OWNED BY public.scene_3dgs.id;


--
-- Name: security_questions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.security_questions (
    id integer NOT NULL,
    question_text character varying(200) NOT NULL,
    sort_order integer DEFAULT 0,
    is_active boolean DEFAULT true,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: security_questions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.security_questions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: security_questions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.security_questions_id_seq OWNED BY public.security_questions.id;


--
-- Name: shop_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shop_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    shop_id uuid NOT NULL,
    item_name character varying(100),
    description text,
    price numeric(10,2),
    quantity integer DEFAULT 0,
    model_url character varying(255),
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: shops; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shops (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    merchant_id uuid,
    shop_name character varying(100),
    "position" jsonb NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: skills; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.skills (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    character_id uuid NOT NULL,
    skill_name character varying(100),
    trigger_text character varying(255),
    effect_type character varying(50),
    effect_duration integer,
    effect_power integer,
    range_distance integer,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: system_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.system_config (
    id integer NOT NULL,
    config_key character varying(255) NOT NULL,
    config_value text,
    description text,
    is_sensitive boolean DEFAULT false,
    updated_by integer,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: system_config_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.system_config_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: system_config_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.system_config_id_seq OWNED BY public.system_config.id;


--
-- Name: teleport_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.teleport_history (
    id integer NOT NULL,
    user_id uuid,
    source_world_id character varying(255),
    source_world_name character varying(255),
    target_world_id character varying(255),
    target_world_name character varying(255),
    context jsonb,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: TABLE teleport_history; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.teleport_history IS '用户跨世界传送历史记录';


--
-- Name: teleport_history_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.teleport_history_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: teleport_history_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.teleport_history_id_seq OWNED BY public.teleport_history.id;


--
-- Name: template_skills; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.template_skills (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    template_id uuid NOT NULL,
    skill_name character varying(100) NOT NULL,
    trigger_text character varying(255),
    skill_type character varying(30) DEFAULT 'attack'::character varying,
    skill_scope character varying(20) DEFAULT 'portable'::character varying,
    animation_clip character varying(100),
    effect_type character varying(50) DEFAULT 'AOE_DAMAGE'::character varying,
    effect_power integer DEFAULT 0,
    range_distance integer DEFAULT 5,
    effect_duration integer DEFAULT 1000,
    cooldown integer DEFAULT 3000,
    particle_effect character varying(100),
    icon_emoji character varying(10) DEFAULT '⚡'::character varying,
    sort_order integer DEFAULT 0,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    anim_glb_url text,
    fx_preset character varying(30) DEFAULT 'none'::character varying,
    fx_color character varying(20) DEFAULT NULL::character varying,
    fx_glow double precision,
    fx_particle character varying(30) DEFAULT NULL::character varying,
    fx_duration integer DEFAULT 2000,
    fx_blade_color character varying(20) DEFAULT NULL::character varying,
    fx_glow_intensity double precision,
    fx_particle_type character varying(30) DEFAULT 'none'::character varying,
    fx_duration_legacy integer DEFAULT 2000,
    fx_sound_url text,
    fx_sound_volume double precision DEFAULT 0.8
);


--
-- Name: terrains; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.terrains (
    id integer NOT NULL,
    name character varying(80) NOT NULL,
    note character varying(200) DEFAULT ''::character varying NOT NULL,
    is_builtin boolean DEFAULT false NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    seed bigint DEFAULT 1 NOT NULL,
    params jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    zone_enabled boolean DEFAULT false NOT NULL,
    zone_x double precision,
    zone_z double precision,
    zone_size double precision,
    zone_priority integer DEFAULT 0 NOT NULL,
    pos_x double precision,
    pos_z double precision,
    width double precision,
    depth double precision,
    base_y double precision DEFAULT 0 NOT NULL,
    color character varying(16) DEFAULT '#2d5016'::character varying,
    grid_size integer DEFAULT 100,
    priority integer DEFAULT 0 NOT NULL
);


--
-- Name: terrains_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.terrains_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: terrains_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.terrains_id_seq OWNED BY public.terrains.id;


--
-- Name: threejs_code_blocks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.threejs_code_blocks (
    id integer NOT NULL,
    name character varying(255) NOT NULL,
    description text,
    code text NOT NULL,
    raw_code text,
    clean_options jsonb DEFAULT '{}'::jsonb,
    tags text[] DEFAULT '{}'::text[],
    thumbnail_url character varying(500),
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    source_type character varying(20) DEFAULT 'paste'::character varying,
    source_url text,
    auto_fixes jsonb DEFAULT '[]'::jsonb,
    import_status character varying(20) DEFAULT 'ok'::character varying
);


--
-- Name: COLUMN threejs_code_blocks.source_type; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.threejs_code_blocks.source_type IS '来源类型：paste | html | js | url（入库渠道，决定是否需重新清洗）';


--
-- Name: COLUMN threejs_code_blocks.source_url; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.threejs_code_blocks.source_url IS '来源 URL（source_type=url/html 时的原始地址）';


--
-- Name: COLUMN threejs_code_blocks.auto_fixes; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.threejs_code_blocks.auto_fixes IS '清洗器实际施加的修改列表（JSONB 数组，审计用；≠ 用户选择的 clean_options）';


--
-- Name: COLUMN threejs_code_blocks.import_status; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.threejs_code_blocks.import_status IS '导入状态：ok | pending | failed（清洗/预检未通过的代码块不参与世界加载）';


--
-- Name: threejs_code_blocks_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.threejs_code_blocks_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: threejs_code_blocks_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.threejs_code_blocks_id_seq OWNED BY public.threejs_code_blocks.id;


--
-- Name: token_usage; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.token_usage (
    nonce character varying(64) NOT NULL,
    principal_type character varying(16) NOT NULL,
    subject_id character varying(255),
    source_world_id character varying(64),
    target_world_id character varying(64),
    used_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: trusted_worlds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trusted_worlds (
    world_id character varying(255) NOT NULL,
    world_name character varying(255) NOT NULL,
    world_url text NOT NULL,
    public_key text NOT NULL,
    enabled boolean DEFAULT true,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    is_central boolean DEFAULT false,
    endpoint_key character varying(500)
);


--
-- Name: TABLE trusted_worlds; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.trusted_worlds IS '信任的其他世界列表';


--
-- Name: ui_controls; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ui_controls (
    id integer NOT NULL,
    control_id character varying(100) NOT NULL,
    control_name character varying(200) NOT NULL,
    control_type character varying(50) NOT NULL,
    category character varying(50) DEFAULT 'general'::character varying NOT NULL,
    position_x character varying(20) DEFAULT '0'::character varying,
    position_y character varying(20) DEFAULT '0'::character varying,
    width character varying(20) DEFAULT 'auto'::character varying,
    height character varying(20) DEFAULT 'auto'::character varying,
    position_type character varying(20) DEFAULT 'fixed'::character varying,
    mobile_position_x character varying(20),
    mobile_position_y character varying(20),
    mobile_width character varying(20),
    mobile_height character varying(20),
    style_config jsonb DEFAULT '{}'::jsonb,
    is_visible boolean DEFAULT true,
    is_enabled boolean DEFAULT true,
    z_index integer DEFAULT 1000,
    related_module character varying(100),
    description text,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    created_by integer,
    updated_by integer,
    h_align character varying(10) DEFAULT 'left'::character varying,
    v_align character varying(10) DEFAULT 'top'::character varying,
    landscape_position_x character varying(20),
    landscape_position_y character varying(20),
    landscape_width character varying(20),
    landscape_height character varying(20)
);


--
-- Name: ui_controls_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ui_controls_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ui_controls_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ui_controls_id_seq OWNED BY public.ui_controls.id;


--
-- Name: uploaded_models; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.uploaded_models (
    id integer NOT NULL,
    file_name character varying(255) NOT NULL,
    saved_file_name character varying(255) NOT NULL,
    path character varying(500) NOT NULL,
    file_type character varying(10) NOT NULL,
    file_size bigint NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    tags text[] DEFAULT '{}'::text[],
    category character varying(50) DEFAULT 'uploaded'::character varying,
    description text,
    auto_tags jsonb DEFAULT '{}'::jsonb,
    thumbnail_path text,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    display_name character varying(255),
    pack_id integer,
    part_category character varying(20) DEFAULT 'model'::character varying NOT NULL
);


--
-- Name: COLUMN uploaded_models.pack_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.uploaded_models.pack_id IS '→ part_libraries.id；NULL=普通模型';


--
-- Name: COLUMN uploaded_models.part_category; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.uploaded_models.part_category IS 'model=用户上传（进上传模型页） | part=零件库扫描（只进零件库页）';


--
-- Name: uploaded_models_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.uploaded_models_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: uploaded_models_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.uploaded_models_id_seq OWNED BY public.uploaded_models.id;


--
-- Name: user_subscriptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_subscriptions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id integer NOT NULL,
    months integer NOT NULL,
    amount_cents integer NOT NULL,
    payment_method character varying(30) DEFAULT 'wechat'::character varying,
    proof_image_url text,
    note text,
    started_at timestamp without time zone,
    expires_at timestamp without time zone NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    txn_no character varying(100),
    order_no character varying(100),
    world_id character varying(100)
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    username character varying(50) NOT NULL,
    email character varying(100) NOT NULL,
    password_hash character varying(255) NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    role character varying(20) DEFAULT 'user'::character varying,
    federation_user boolean DEFAULT false,
    security_question_id integer,
    security_answer character varying(255)
);


--
-- Name: v_all_models; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.v_all_models AS
 SELECT 'geometry'::text AS source,
    (geometry_buildings.id)::text AS model_id,
    geometry_buildings.name,
    geometry_buildings.description,
    geometry_buildings.template_id AS model_type,
    NULL::character varying AS model_path,
    geometry_buildings.tags,
    geometry_buildings.category,
    geometry_buildings.auto_tags,
    geometry_buildings.created_at,
    geometry_buildings.updated_at
   FROM public.geometry_buildings
UNION ALL
 SELECT 'uploaded'::text AS source,
    (uploaded_models.id)::text AS model_id,
    uploaded_models.file_name AS name,
    uploaded_models.description,
    uploaded_models.file_type AS model_type,
    uploaded_models.path AS model_path,
    uploaded_models.tags,
    uploaded_models.category,
    uploaded_models.auto_tags,
    uploaded_models.created_at,
    uploaded_models.updated_at
   FROM public.uploaded_models
UNION ALL
 SELECT 'ai_building'::text AS source,
    (generated_buildings.id)::text AS model_id,
    generated_buildings.name,
    COALESCE(generated_buildings.description, generated_buildings.prompt) AS description,
    'ai_generated'::character varying AS model_type,
    COALESCE(generated_buildings.model_url, (generated_buildings.local_path)::text) AS model_path,
    generated_buildings.tags,
    'ai_generated'::character varying AS category,
    '{}'::jsonb AS auto_tags,
    generated_buildings.created_at,
    generated_buildings.updated_at
   FROM public.generated_buildings
  WHERE (((generated_buildings.status)::text = 'completed'::text) AND ((generated_buildings.model_url IS NOT NULL) OR (generated_buildings.local_path IS NOT NULL)));


--
-- Name: visitor_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.visitor_sessions (
    id bigint NOT NULL,
    visitor_type character varying(10) NOT NULL,
    session_key character varying(128) NOT NULL,
    user_id uuid,
    ip character varying(64),
    ua text,
    world_id text,
    entered_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    left_at timestamp with time zone,
    duration_sec integer,
    end_reason character varying(16)
);


--
-- Name: visitor_sessions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.visitor_sessions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: visitor_sessions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.visitor_sessions_id_seq OWNED BY public.visitor_sessions.id;


--
-- Name: wallet_transactions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wallet_transactions (
    id bigint NOT NULL,
    owner_type character varying(10) NOT NULL,
    owner_id uuid NOT NULL,
    currency character varying(20) DEFAULT 'coin'::character varying NOT NULL,
    amount bigint NOT NULL,
    balance_after bigint NOT NULL,
    kind character varying(40) NOT NULL,
    idempotency_key character varying(100),
    ref_type character varying(40),
    ref_id character varying(100),
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: wallet_transactions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.wallet_transactions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: wallet_transactions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.wallet_transactions_id_seq OWNED BY public.wallet_transactions.id;


--
-- Name: wallets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wallets (
    owner_type character varying(10) DEFAULT 'user'::character varying NOT NULL,
    owner_id uuid NOT NULL,
    currency character varying(20) DEFAULT 'coin'::character varying NOT NULL,
    balance bigint DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT wallets_balance_check CHECK ((balance >= 0))
);


--
-- Name: weapon_skills; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.weapon_skills (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    weapon_id uuid NOT NULL,
    skill_name character varying(100) NOT NULL,
    effect_type character varying(30) DEFAULT 'none'::character varying,
    trigger_type character varying(30) DEFAULT 'manual'::character varying,
    duration integer DEFAULT 3000,
    sound_url text,
    sort_order integer DEFAULT 0,
    is_confirmed boolean DEFAULT false,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: weapons; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.weapons (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(100) NOT NULL,
    weapon_type character varying(30) DEFAULT 'builtin_lightsaber'::character varying,
    glb_url text,
    config jsonb DEFAULT '{}'::jsonb,
    is_active boolean DEFAULT true,
    sort_order integer DEFAULT 0,
    created_by_admin_id integer,
    created_by_name character varying(100),
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    default_effect character varying(30) DEFAULT 'none'::character varying,
    icon_emoji character varying(10)
);


--
-- Name: world_activities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_activities (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    world_id character varying(100) NOT NULL,
    kind character varying(40) NOT NULL,
    title character varying(200) NOT NULL,
    description text,
    region_key character varying(60),
    created_by character varying(60) DEFAULT 'world_ai'::character varying NOT NULL,
    origin character varying(20) DEFAULT 'ai'::character varying NOT NULL,
    status character varying(20) DEFAULT 'scheduled'::character varying NOT NULL,
    schedule jsonb DEFAULT '{}'::jsonb NOT NULL,
    gameplay_def character varying(40),
    gameplay_params jsonb DEFAULT '{}'::jsonb NOT NULL,
    rules jsonb DEFAULT '{}'::jsonb NOT NULL,
    win_when jsonb DEFAULT '[]'::jsonb NOT NULL,
    spawned_object_ids jsonb DEFAULT '[]'::jsonb NOT NULL,
    reward jsonb,
    participants jsonb DEFAULT '[]'::jsonb NOT NULL,
    result jsonb,
    reward_summary jsonb,
    plan_step_id uuid,
    scheduled_at timestamp with time zone,
    started_at timestamp with time zone,
    settling_at timestamp with time zone,
    finished_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_world_activities_status CHECK (((status)::text = ANY ((ARRAY['scheduled'::character varying, 'announced'::character varying, 'running'::character varying, 'settling'::character varying, 'finished'::character varying, 'cancelled'::character varying])::text[])))
);


--
-- Name: world_activity_participants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_activity_participants (
    id bigint NOT NULL,
    activity_id uuid NOT NULL,
    actor_type character varying(10) NOT NULL,
    actor_id character varying(100) NOT NULL,
    score bigint DEFAULT 0 NOT NULL,
    reward_granted boolean DEFAULT false NOT NULL,
    joined_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: world_activity_participants_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.world_activity_participants_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: world_activity_participants_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.world_activity_participants_id_seq OWNED BY public.world_activity_participants.id;


--
-- Name: world_ai_configs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_ai_configs (
    id integer NOT NULL,
    world_id character varying(100) NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    provider_id integer,
    model character varying(150),
    system_prompt text,
    temperature real DEFAULT 0.4 NOT NULL,
    max_tokens integer DEFAULT 4000 NOT NULL,
    allowed_scopes text[] DEFAULT '{}'::text[] NOT NULL,
    allowed_regions uuid[],
    risk_policy jsonb DEFAULT '{"low": "auto", "high": "approve", "medium": "auto"}'::jsonb NOT NULL,
    autonomy character varying(20) DEFAULT 'managed'::character varying NOT NULL,
    provider_map jsonb DEFAULT '{}'::jsonb NOT NULL,
    context_window_tokens integer,
    budget jsonb DEFAULT '{"toolsPerDay": 200, "toolsPerRun": 12, "tokensPerDay": 2000000, "llmCallsPerDay": 60, "newObjectsPerRun": 20, "wallClockSecPerRun": 180}'::jsonb NOT NULL,
    schedule jsonb DEFAULT '{"planHours": 6, "observeMin": 10, "optimizeHours": 24}'::jsonb NOT NULL,
    runtime_state character varying(20) DEFAULT 'stopped'::character varying NOT NULL,
    last_heartbeat_at timestamp with time zone,
    last_error text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: world_ai_configs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.world_ai_configs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: world_ai_configs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.world_ai_configs_id_seq OWNED BY public.world_ai_configs.id;


--
-- Name: world_ai_credentials; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_ai_credentials (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    world_id character varying(100) NOT NULL,
    name character varying(120) NOT NULL,
    key_hash character varying(255) NOT NULL,
    key_prefix character varying(40) NOT NULL,
    scopes text[] DEFAULT '{}'::text[] NOT NULL,
    status character varying(20) DEFAULT 'active'::character varying NOT NULL,
    expires_at timestamp with time zone,
    last_used_at timestamp with time zone,
    usage_count integer DEFAULT 0 NOT NULL,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now(),
    created_by character varying(120)
);


--
-- Name: world_ai_experiments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_ai_experiments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    world_id character varying(100) NOT NULL,
    region_key character varying(60),
    rule character varying(10) NOT NULL,
    hypothesis text NOT NULL,
    metric_key character varying(40) DEFAULT 'visits'::character varying NOT NULL,
    status character varying(20) DEFAULT 'experimenting'::character varying NOT NULL,
    baseline_value numeric,
    experiment_value numeric,
    delta_pct numeric,
    sample_n integer DEFAULT 0 NOT NULL,
    change_steps jsonb DEFAULT '[]'::jsonb NOT NULL,
    baseline_days integer DEFAULT 7 NOT NULL,
    experiment_days integer DEFAULT 3 NOT NULL,
    cooldown_until timestamp with time zone NOT NULL,
    verdict_note text,
    decided_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    region_id uuid,
    CONSTRAINT ck_world_ai_exp_status CHECK (((status)::text = ANY ((ARRAY['experimenting'::character varying, 'solidified'::character varying, 'rolled_back'::character varying, 'inconclusive'::character varying])::text[])))
);


--
-- Name: world_approvals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_approvals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    world_id character varying(100) NOT NULL,
    target_type character varying(20) NOT NULL,
    target_id uuid NOT NULL,
    risk_tier character varying(10) NOT NULL,
    payload jsonb,
    decision character varying(20),
    decided_by integer,
    decided_at timestamp with time zone,
    comment text,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: world_build_missions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_build_missions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    world_id character varying(100) NOT NULL,
    region_key character varying(60) NOT NULL,
    title character varying(120) NOT NULL,
    prompt text NOT NULL,
    constraints jsonb DEFAULT '{}'::jsonb NOT NULL,
    budget jsonb DEFAULT '{}'::jsonb NOT NULL,
    autonomy_snapshot character varying(20) DEFAULT 'managed'::character varying NOT NULL,
    status character varying(20) DEFAULT 'draft'::character varying NOT NULL,
    plan jsonb DEFAULT '{}'::jsonb NOT NULL,
    executed_stats jsonb DEFAULT '{}'::jsonb NOT NULL,
    provider_id integer,
    provider_resolution jsonb DEFAULT '{}'::jsonb NOT NULL,
    origin character varying(20) DEFAULT 'ai'::character varying NOT NULL,
    created_by character varying(64) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    CONSTRAINT ck_world_build_missions_autonomy CHECK (((autonomy_snapshot)::text = ANY ((ARRAY['managed'::character varying, 'semi_autonomous'::character varying, 'autonomous'::character varying])::text[]))),
    CONSTRAINT ck_world_build_missions_placement_policy CHECK ((COALESCE((constraints ->> 'placement_policy'::text), 'avoid'::text) = 'avoid'::text)),
    CONSTRAINT ck_world_build_missions_status CHECK (((status)::text = ANY ((ARRAY['draft'::character varying, 'queued'::character varying, 'running'::character varying, 'completed'::character varying, 'failed'::character varying, 'rolled_back'::character varying, 'cancelled'::character varying])::text[])))
);


--
-- Name: world_chat_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_chat_log (
    id bigint NOT NULL,
    sender_type character varying(10) NOT NULL,
    sender_id character varying(80),
    sender_name character varying(100) NOT NULL,
    message text NOT NULL,
    "position" jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: world_chat_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.world_chat_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: world_chat_log_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.world_chat_log_id_seq OWNED BY public.world_chat_log.id;


--
-- Name: world_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_config (
    key character varying(255) NOT NULL,
    value text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: TABLE world_config; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.world_config IS '世界配置表，存储当前世界的联邦配置';


--
-- Name: world_drops; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_drops (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    code_id uuid NOT NULL,
    monster_id uuid,
    "position" jsonb DEFAULT '{"x": 0, "y": 0, "z": 0}'::jsonb NOT NULL,
    dropped_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    expires_at timestamp without time zone NOT NULL,
    is_picked boolean DEFAULT false,
    picked_by uuid,
    picked_at timestamp without time zone
);


--
-- Name: world_entities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_entities (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    world_id character varying(100) NOT NULL,
    entity_type character varying(40) NOT NULL,
    name character varying(120) NOT NULL,
    purpose character varying(40),
    region_key character varying(60),
    visual jsonb NOT NULL,
    physical jsonb NOT NULL,
    npc_refs jsonb DEFAULT '[]'::jsonb NOT NULL,
    gameplay jsonb DEFAULT '{}'::jsonb NOT NULL,
    origin character varying(20) DEFAULT 'ai'::character varying NOT NULL,
    created_by character varying(64),
    spec jsonb,
    spec_hash text,
    state jsonb DEFAULT '{"phase": "building", "active": true}'::jsonb NOT NULL,
    entity_state jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: world_entity_parts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_entity_parts (
    id bigint NOT NULL,
    entity_id uuid NOT NULL,
    world_object_id integer,
    part_key character varying(60) NOT NULL,
    part_role character varying(40) NOT NULL,
    asset_ref jsonb,
    local_transform jsonb,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: world_entity_parts_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.world_entity_parts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: world_entity_parts_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.world_entity_parts_id_seq OWNED BY public.world_entity_parts.id;


--
-- Name: world_events_seq_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.world_events_seq_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: world_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_events (
    id bigint NOT NULL,
    seq bigint DEFAULT nextval('public.world_events_seq_seq'::regclass) NOT NULL,
    world_id character varying(100) NOT NULL,
    type character varying(40) NOT NULL,
    actor_type character varying(10),
    actor_id character varying(100),
    region_id uuid,
    entity_id uuid,
    world_object_id integer,
    target_id character varying(100),
    x real,
    y real,
    z real,
    payload jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: world_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.world_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: world_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.world_events_id_seq OWNED BY public.world_events.id;


--
-- Name: world_gen3d_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_gen3d_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    world_id character varying(100) NOT NULL,
    status character varying(20) DEFAULT 'queued'::character varying NOT NULL,
    provider character varying(40) DEFAULT 'tripo'::character varying NOT NULL,
    provider_task_id character varying(200),
    idempotency_key character varying(200),
    prompt text,
    spec jsonb DEFAULT '{}'::jsonb NOT NULL,
    params jsonb DEFAULT '{}'::jsonb NOT NULL,
    result jsonb,
    error text,
    attempts integer DEFAULT 0 NOT NULL,
    created_by character varying(120),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: world_goals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_goals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    world_id character varying(100) NOT NULL,
    title character varying(200) NOT NULL,
    vision text,
    hard_rules text[] DEFAULT '{}'::text[] NOT NULL,
    soft_prefs text[] DEFAULT '{}'::text[] NOT NULL,
    is_primary boolean DEFAULT false NOT NULL,
    source character varying(20) DEFAULT 'human'::character varying NOT NULL,
    approved_by integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: world_interactions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_interactions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    world_id character varying(100) NOT NULL,
    entity_id uuid,
    world_object_id integer,
    region_key character varying(60),
    interaction_type character varying(30) NOT NULL,
    key character varying(60) NOT NULL,
    label character varying(120),
    "position" jsonb,
    radius real DEFAULT 3.0 NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    conditions jsonb DEFAULT '{}'::jsonb NOT NULL,
    grants jsonb,
    once_per_day boolean DEFAULT false NOT NULL,
    daily_count integer DEFAULT 0 NOT NULL,
    daily_reset_on date,
    origin character varying(20) DEFAULT 'ai'::character varying NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: world_memories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_memories (
    id bigint NOT NULL,
    world_id character varying(100) NOT NULL,
    scope character varying(20) NOT NULL,
    subject_id character varying(128),
    kind character varying(20) NOT NULL,
    content text NOT NULL,
    importance smallint DEFAULT 3 NOT NULL,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    source character varying(20) DEFAULT 'operator'::character varying NOT NULL,
    plan_id uuid,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: world_memories_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.world_memories_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: world_memories_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.world_memories_id_seq OWNED BY public.world_memories.id;


--
-- Name: world_metrics_daily; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_metrics_daily (
    day date NOT NULL,
    world_id character varying(100) NOT NULL,
    region_id uuid DEFAULT '00000000-0000-0000-0000-000000000000'::uuid NOT NULL,
    metric_key character varying(40) NOT NULL,
    metric_value numeric DEFAULT 0 NOT NULL,
    computed_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: world_missions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_missions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    world_id character varying(100) NOT NULL,
    statement text NOT NULL,
    north_star jsonb DEFAULT '{}'::jsonb NOT NULL,
    phases jsonb DEFAULT '[]'::jsonb NOT NULL,
    current_phase smallint DEFAULT 1 NOT NULL,
    weekly_plan jsonb DEFAULT '{}'::jsonb NOT NULL,
    last_report jsonb,
    monthly_budget jsonb DEFAULT '{}'::jsonb NOT NULL,
    pending_statement text,
    review_options jsonb,
    status character varying(20) DEFAULT 'draft'::character varying NOT NULL,
    paused_reason text,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: world_object_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_object_groups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    world_id character varying(100),
    name character varying(120) NOT NULL,
    color character varying(16),
    collapsed boolean DEFAULT false NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: world_objects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_objects (
    id integer NOT NULL,
    type character varying(50) NOT NULL,
    name character varying(255),
    model_path character varying(500),
    position_x double precision DEFAULT 0,
    position_y double precision DEFAULT 0,
    position_z double precision DEFAULT 0,
    rotation_x double precision DEFAULT 0,
    rotation_y double precision DEFAULT 0,
    rotation_z double precision DEFAULT 0,
    scale_x double precision DEFAULT 1,
    scale_y double precision DEFAULT 1,
    scale_z double precision DEFAULT 1,
    building_id integer,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    model_type character varying(50),
    threejs_code text,
    world_id integer DEFAULT 1,
    video_props jsonb DEFAULT '{"loop": false, "muted": true, "autoplay": false}'::jsonb,
    has_collision boolean DEFAULT false,
    custom_config jsonb,
    is_locked boolean DEFAULT false,
    agent_description text,
    origin character varying(20) DEFAULT 'human'::character varying,
    created_by character varying(64),
    entity_id uuid,
    region_id character varying(60),
    visible boolean DEFAULT true,
    cast_shadow boolean DEFAULT true,
    receive_shadow boolean DEFAULT true,
    group_id uuid
);


--
-- Name: COLUMN world_objects.has_collision; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.world_objects.has_collision IS '是否启用碰撞检测，默认关闭';


--
-- Name: COLUMN world_objects.custom_config; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.world_objects.custom_config IS '对象自定义配置(JSONB)，可包含粒子、动画、材质等参数';


--
-- Name: world_objects_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.world_objects_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: world_objects_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.world_objects_id_seq OWNED BY public.world_objects.id;



--
-- Name: world_plan_steps; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_plan_steps (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    plan_id uuid NOT NULL,
    phase_no integer DEFAULT 1 NOT NULL,
    seq integer NOT NULL,
    tool_name character varying(60) NOT NULL,
    params jsonb NOT NULL,
    rationale text,
    expected_effect jsonb,
    verify_tool character varying(60),
    verify_params jsonb,
    risk_tier character varying(10) DEFAULT 'low'::character varying NOT NULL,
    human_risk_locked boolean DEFAULT false NOT NULL,
    status character varying(20) DEFAULT 'pending'::character varying NOT NULL,
    execution_id bigint,
    result jsonb,
    error text,
    scheduled_at timestamp with time zone,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: world_plans; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_plans (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    world_id character varying(100) NOT NULL,
    goal_id uuid,
    version integer DEFAULT 1 NOT NULL,
    title character varying(200) NOT NULL,
    summary text,
    overview text,
    phases jsonb DEFAULT '[]'::jsonb NOT NULL,
    risks jsonb DEFAULT '[]'::jsonb NOT NULL,
    status character varying(20) DEFAULT 'draft'::character varying NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    reviewed_by integer,
    reviewed_at timestamp with time zone,
    approved_by integer,
    approved_at timestamp with time zone,
    rejected_reason text,
    progress jsonb DEFAULT '{"doneSteps": 0, "totalSteps": 0, "failedSteps": 0, "currentStepId": null}'::jsonb NOT NULL,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    generated_by_plan_id uuid,
    llm_call_id bigint,
    prompt_digest text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: world_regions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_regions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    region_key character varying(60) NOT NULL,
    world_id character varying(100) NOT NULL,
    name character varying(120) NOT NULL,
    purpose character varying(40),
    bounds jsonb NOT NULL,
    autonomy character varying(20) NOT NULL,
    gridsnap jsonb DEFAULT '{}'::jsonb NOT NULL,
    constraints jsonb DEFAULT '{}'::jsonb NOT NULL,
    gameplay jsonb DEFAULT '{}'::jsonb NOT NULL,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    status character varying(20) DEFAULT 'active'::character varying NOT NULL,
    metrics jsonb DEFAULT '{}'::jsonb NOT NULL,
    notes text,
    last_active_at timestamp with time zone,
    preferred_provider_id integer,
    origin character varying(20) DEFAULT 'ai'::character varying NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_world_regions_autonomy CHECK (((autonomy)::text = ANY ((ARRAY['managed'::character varying, 'semi_autonomous'::character varying, 'autonomous'::character varying])::text[]))),
    CONSTRAINT ck_world_regions_bounds_kind CHECK (((bounds ->> 'kind'::text) = 'rect'::text))
);


--
-- Name: world_reward_grants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_reward_grants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    world_id character varying(100) NOT NULL,
    actor_type character varying(10) NOT NULL,
    actor_id character varying(100) NOT NULL,
    interaction_id uuid,
    interaction_key character varying(60),
    region_key character varying(60),
    code_id uuid,
    code character varying(120),
    count integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: world_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_rules (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    pvp_enabled boolean DEFAULT false,
    pve_enabled boolean DEFAULT true,
    allow_foreign_attack boolean DEFAULT false,
    damage_multiplier double precision DEFAULT 1.0,
    allow_skill_types text[] DEFAULT ARRAY['perform'::text, 'build'::text],
    max_foreign_level integer DEFAULT 999,
    respawn_enabled boolean DEFAULT true,
    friendly_fire boolean DEFAULT false,
    world_type character varying(30) DEFAULT 'normal'::character varying,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: world_sfx_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_sfx_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    status character varying(20) DEFAULT 'queued'::character varying NOT NULL,
    provider character varying(60) DEFAULT 'doubao_seed_audio'::character varying NOT NULL,
    model character varying(80),
    prompt text NOT NULL,
    prompt_en text,
    duration_sec numeric(6,2),
    sample_rate integer DEFAULT 44100 NOT NULL,
    format character varying(16) DEFAULT 'mp3'::character varying NOT NULL,
    preview_path text,
    preview_url text,
    size_bytes integer,
    actual_duration numeric(8,2),
    imported boolean DEFAULT false NOT NULL,
    asset_url text,
    asset_name text,
    asset_size integer,
    compress_ratio numeric(6,2),
    params jsonb DEFAULT '{}'::jsonb NOT NULL,
    error text,
    error_hint text,
    attempts integer DEFAULT 0 NOT NULL,
    latency_ms integer,
    created_by character varying(120),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: world_sky_presets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_sky_presets (
    id integer NOT NULL,
    name character varying(60) NOT NULL,
    kind character varying(16) DEFAULT 'image'::character varying NOT NULL,
    url character varying(255) NOT NULL,
    width integer,
    height integer,
    use_env boolean DEFAULT false NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: world_sky_presets_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.world_sky_presets_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: world_sky_presets_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.world_sky_presets_id_seq OWNED BY public.world_sky_presets.id;


--
-- Name: world_task_progress; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_task_progress (
    id bigint NOT NULL,
    task_id uuid NOT NULL,
    actor_type character varying(10) NOT NULL,
    actor_id character varying(100) NOT NULL,
    state jsonb DEFAULT '{}'::jsonb NOT NULL,
    status character varying(20) DEFAULT 'active'::character varying NOT NULL,
    reward_granted boolean DEFAULT false NOT NULL,
    claimed_at timestamp with time zone,
    completed_at timestamp with time zone,
    objective_index integer DEFAULT 0 NOT NULL,
    last_seq bigint DEFAULT 0 NOT NULL
);


--
-- Name: world_task_progress_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.world_task_progress_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: world_task_progress_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.world_task_progress_id_seq OWNED BY public.world_task_progress.id;


--
-- Name: world_tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_tasks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    world_id character varying(100) NOT NULL,
    title character varying(200) NOT NULL,
    description text,
    type character varying(30) DEFAULT 'side'::character varying NOT NULL,
    objectives jsonb DEFAULT '[]'::jsonb NOT NULL,
    region_key character varying(60),
    region_ref uuid,
    entity_id uuid,
    giver jsonb,
    status character varying(20) DEFAULT 'published'::character varying NOT NULL,
    visibility character varying(20) DEFAULT 'agent_only'::character varying NOT NULL,
    repeatable boolean DEFAULT false NOT NULL,
    max_completions integer,
    completion_count integer DEFAULT 0 NOT NULL,
    reward jsonb,
    conditions jsonb DEFAULT '{}'::jsonb NOT NULL,
    origin character varying(20) DEFAULT 'ai'::character varying NOT NULL,
    plan_step_id uuid,
    world_day integer,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    giver_type character varying(20),
    giver_id character varying(100),
    source_template character varying(60),
    gameplay_def character varying(40),
    CONSTRAINT ck_world_tasks_visibility CHECK (((visibility)::text = ANY ((ARRAY['public'::character varying, 'agent_only'::character varying, 'human_only'::character varying])::text[])))
);


--
-- Name: world_tool_executions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_tool_executions (
    id bigint NOT NULL,
    world_id character varying(100) NOT NULL,
    plan_id uuid,
    plan_step_id uuid,
    tool_name character varying(60) NOT NULL,
    params jsonb NOT NULL,
    risk_tier character varying(10) NOT NULL,
    status character varying(20) NOT NULL,
    before_state jsonb,
    after_state jsonb,
    undo_payload jsonb,
    undoable boolean DEFAULT false NOT NULL,
    approval_id uuid,
    actor character varying(64) NOT NULL,
    reason text,
    error text,
    result jsonb,
    latency_ms integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone
);


--
-- Name: world_tool_executions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.world_tool_executions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: world_tool_executions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.world_tool_executions_id_seq OWNED BY public.world_tool_executions.id;


--
-- Name: world_weather; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.world_weather (
    id integer NOT NULL,
    weather_type character varying(30) DEFAULT 'sunny'::character varying NOT NULL,
    sky_mode character varying(20) DEFAULT 'day'::character varying NOT NULL,
    fog_enabled boolean DEFAULT false NOT NULL,
    fog_density double precision DEFAULT 0.01 NOT NULL,
    rain_intensity double precision DEFAULT 0.5 NOT NULL,
    snow_intensity double precision DEFAULT 0.5 NOT NULL,
    wind_speed double precision DEFAULT 1.0 NOT NULL,
    sun_angle double precision DEFAULT 45 NOT NULL,
    day_cycle_enabled boolean DEFAULT false NOT NULL,
    day_cycle_speed double precision DEFAULT 1.0 NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    fog_color character varying(20) DEFAULT '#cccccc'::character varying,
    intensity double precision DEFAULT 1.0,
    duration integer DEFAULT 0,
    start_time timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    end_time timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: world_weather_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.world_weather_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: world_weather_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.world_weather_id_seq OWNED BY public.world_weather.id;


--
-- Name: account_lockouts id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_lockouts ALTER COLUMN id SET DEFAULT nextval('public.account_lockouts_id_seq'::regclass);


--
-- Name: admin_action_logs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_action_logs ALTER COLUMN id SET DEFAULT nextval('public.admin_action_logs_id_seq'::regclass);


--
-- Name: admin_sessions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_sessions ALTER COLUMN id SET DEFAULT nextval('public.admin_sessions_id_seq'::regclass);


--
-- Name: admin_users id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_users ALTER COLUMN id SET DEFAULT nextval('public.admin_users_id_seq'::regclass);


--
-- Name: ai_call_log id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_call_log ALTER COLUMN id SET DEFAULT nextval('public.ai_call_log_id_seq'::regclass);


--
-- Name: ai_generated_scenes id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_generated_scenes ALTER COLUMN id SET DEFAULT nextval('public.ai_generated_scenes_id_seq'::regclass);


--
-- Name: ai_provider_audit_log id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_provider_audit_log ALTER COLUMN id SET DEFAULT nextval('public.ai_provider_audit_log_id_seq'::regclass);


--
-- Name: ai_provider_configs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_provider_configs ALTER COLUMN id SET DEFAULT nextval('public.ai_provider_configs_id_seq'::regclass);


--
-- Name: ai_providers id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_providers ALTER COLUMN id SET DEFAULT nextval('public.ai_providers_id_seq'::regclass);


--
-- Name: ai_scene_favorites id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_scene_favorites ALTER COLUMN id SET DEFAULT nextval('public.ai_scene_favorites_id_seq'::regclass);


--
-- Name: config_audit_log id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.config_audit_log ALTER COLUMN id SET DEFAULT nextval('public.config_audit_log_id_seq'::regclass);


--
-- Name: gallery_configs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.gallery_configs ALTER COLUMN id SET DEFAULT nextval('public.gallery_configs_id_seq'::regclass);


--
-- Name: gallery_items id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.gallery_items ALTER COLUMN id SET DEFAULT nextval('public.gallery_items_id_seq'::regclass);


--
-- Name: game_config id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.game_config ALTER COLUMN id SET DEFAULT nextval('public.game_config_id_seq'::regclass);


--
-- Name: generated_buildings id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.generated_buildings ALTER COLUMN id SET DEFAULT nextval('public.generated_buildings_id_seq'::regclass);


--
-- Name: geometry_buildings id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.geometry_buildings ALTER COLUMN id SET DEFAULT nextval('public.geometry_buildings_id_seq'::regclass);


--
-- Name: login_attempts id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.login_attempts ALTER COLUMN id SET DEFAULT nextval('public.login_attempts_id_seq'::regclass);


--
-- Name: maintenance_logs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.maintenance_logs ALTER COLUMN id SET DEFAULT nextval('public.maintenance_logs_id_seq'::regclass);


--
-- Name: model_tags id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.model_tags ALTER COLUMN id SET DEFAULT nextval('public.model_tags_id_seq'::regclass);


--
-- Name: part_libraries id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.part_libraries ALTER COLUMN id SET DEFAULT nextval('public.part_libraries_id_seq'::regclass);


--
-- Name: part_library_items id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.part_library_items ALTER COLUMN id SET DEFAULT nextval('public.part_library_items_id_seq'::regclass);


--
-- Name: password_reset_tokens id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.password_reset_tokens ALTER COLUMN id SET DEFAULT nextval('public.password_reset_tokens_id_seq'::regclass);


--
-- Name: scene_3dgs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scene_3dgs ALTER COLUMN id SET DEFAULT nextval('public.scene_3dgs_id_seq'::regclass);


--
-- Name: security_questions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.security_questions ALTER COLUMN id SET DEFAULT nextval('public.security_questions_id_seq'::regclass);


--
-- Name: system_config id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.system_config ALTER COLUMN id SET DEFAULT nextval('public.system_config_id_seq'::regclass);


--
-- Name: teleport_history id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.teleport_history ALTER COLUMN id SET DEFAULT nextval('public.teleport_history_id_seq'::regclass);


--
-- Name: terrains id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.terrains ALTER COLUMN id SET DEFAULT nextval('public.terrains_id_seq'::regclass);


--
-- Name: threejs_code_blocks id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.threejs_code_blocks ALTER COLUMN id SET DEFAULT nextval('public.threejs_code_blocks_id_seq'::regclass);


--
-- Name: ui_controls id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ui_controls ALTER COLUMN id SET DEFAULT nextval('public.ui_controls_id_seq'::regclass);


--
-- Name: uploaded_models id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.uploaded_models ALTER COLUMN id SET DEFAULT nextval('public.uploaded_models_id_seq'::regclass);


--
-- Name: visitor_sessions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.visitor_sessions ALTER COLUMN id SET DEFAULT nextval('public.visitor_sessions_id_seq'::regclass);


--
-- Name: wallet_transactions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wallet_transactions ALTER COLUMN id SET DEFAULT nextval('public.wallet_transactions_id_seq'::regclass);


--
-- Name: world_activity_participants id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_activity_participants ALTER COLUMN id SET DEFAULT nextval('public.world_activity_participants_id_seq'::regclass);


--
-- Name: world_ai_configs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_ai_configs ALTER COLUMN id SET DEFAULT nextval('public.world_ai_configs_id_seq'::regclass);


--
-- Name: world_chat_log id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_chat_log ALTER COLUMN id SET DEFAULT nextval('public.world_chat_log_id_seq'::regclass);


--
-- Name: world_entity_parts id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_entity_parts ALTER COLUMN id SET DEFAULT nextval('public.world_entity_parts_id_seq'::regclass);


--
-- Name: world_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_events ALTER COLUMN id SET DEFAULT nextval('public.world_events_id_seq'::regclass);


--
-- Name: world_memories id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_memories ALTER COLUMN id SET DEFAULT nextval('public.world_memories_id_seq'::regclass);


--
-- Name: world_objects id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_objects ALTER COLUMN id SET DEFAULT nextval('public.world_objects_id_seq'::regclass);


--
-- Name: world_sky_presets id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_sky_presets ALTER COLUMN id SET DEFAULT nextval('public.world_sky_presets_id_seq'::regclass);


--
-- Name: world_task_progress id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_task_progress ALTER COLUMN id SET DEFAULT nextval('public.world_task_progress_id_seq'::regclass);


--
-- Name: world_tool_executions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_tool_executions ALTER COLUMN id SET DEFAULT nextval('public.world_tool_executions_id_seq'::regclass);


--
-- Name: world_weather id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_weather ALTER COLUMN id SET DEFAULT nextval('public.world_weather_id_seq'::regclass);


--
-- Name: account_lockouts account_lockouts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_lockouts
    ADD CONSTRAINT account_lockouts_pkey PRIMARY KEY (id);


--
-- Name: ad_slots ad_slots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ad_slots
    ADD CONSTRAINT ad_slots_pkey PRIMARY KEY (id);


--
-- Name: admin_action_logs admin_action_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_action_logs
    ADD CONSTRAINT admin_action_logs_pkey PRIMARY KEY (id);


--
-- Name: admin_sessions admin_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_sessions
    ADD CONSTRAINT admin_sessions_pkey PRIMARY KEY (id);


--
-- Name: admin_users admin_users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_users
    ADD CONSTRAINT admin_users_pkey PRIMARY KEY (id);


--
-- Name: admin_users admin_users_username_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_users
    ADD CONSTRAINT admin_users_username_key UNIQUE (username);


--
-- Name: agent_api_keys agent_api_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_api_keys
    ADD CONSTRAINT agent_api_keys_pkey PRIMARY KEY (id);


--
-- Name: agent_sessions agent_sessions_jti_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_sessions
    ADD CONSTRAINT agent_sessions_jti_key UNIQUE (jti);


--
-- Name: agent_sessions agent_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_sessions
    ADD CONSTRAINT agent_sessions_pkey PRIMARY KEY (id);


--
-- Name: agent_transient_sessions agent_transient_sessions_jti_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_transient_sessions
    ADD CONSTRAINT agent_transient_sessions_jti_key UNIQUE (jti);


--
-- Name: agent_transient_sessions agent_transient_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_transient_sessions
    ADD CONSTRAINT agent_transient_sessions_pkey PRIMARY KEY (id);


--
-- Name: agents agents_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agents
    ADD CONSTRAINT agents_name_key UNIQUE (name);


--
-- Name: agents agents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agents
    ADD CONSTRAINT agents_pkey PRIMARY KEY (id);


--
-- Name: ai_call_log ai_call_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_call_log
    ADD CONSTRAINT ai_call_log_pkey PRIMARY KEY (id);


--
-- Name: ai_generated_scenes ai_generated_scenes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_generated_scenes
    ADD CONSTRAINT ai_generated_scenes_pkey PRIMARY KEY (id);


--
-- Name: ai_provider_audit_log ai_provider_audit_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_provider_audit_log
    ADD CONSTRAINT ai_provider_audit_log_pkey PRIMARY KEY (id);


--
-- Name: ai_provider_configs ai_provider_configs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_provider_configs
    ADD CONSTRAINT ai_provider_configs_pkey PRIMARY KEY (id);


--
-- Name: ai_provider_configs ai_provider_configs_provider_id_config_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_provider_configs
    ADD CONSTRAINT ai_provider_configs_provider_id_config_key_key UNIQUE (provider_id, config_key);


--
-- Name: ai_providers ai_providers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_providers
    ADD CONSTRAINT ai_providers_pkey PRIMARY KEY (id);


--
-- Name: ai_providers ai_providers_provider_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_providers
    ADD CONSTRAINT ai_providers_provider_name_key UNIQUE (provider_name);


--
-- Name: ai_scene_favorites ai_scene_favorites_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_scene_favorites
    ADD CONSTRAINT ai_scene_favorites_pkey PRIMARY KEY (id);


--
-- Name: ai_scene_favorites ai_scene_favorites_scene_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_scene_favorites
    ADD CONSTRAINT ai_scene_favorites_scene_id_user_id_key UNIQUE (scene_id, user_id);


--
-- Name: animation_library animation_library_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.animation_library
    ADD CONSTRAINT animation_library_pkey PRIMARY KEY (id);


--
-- Name: bone_mappings bone_mappings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bone_mappings
    ADD CONSTRAINT bone_mappings_pkey PRIMARY KEY (id);


--
-- Name: bone_mappings bone_mappings_template_id_source_bone_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bone_mappings
    ADD CONSTRAINT bone_mappings_template_id_source_bone_name_key UNIQUE (template_id, source_bone_name);


--
-- Name: buildings buildings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.buildings
    ADD CONSTRAINT buildings_pkey PRIMARY KEY (id);


--
-- Name: character_appearance character_appearance_character_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.character_appearance
    ADD CONSTRAINT character_appearance_character_id_key UNIQUE (character_id);


--
-- Name: character_appearance character_appearance_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.character_appearance
    ADD CONSTRAINT character_appearance_pkey PRIMARY KEY (id);


--
-- Name: character_templates character_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.character_templates
    ADD CONSTRAINT character_templates_pkey PRIMARY KEY (id);


--
-- Name: characters characters_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.characters
    ADD CONSTRAINT characters_pkey PRIMARY KEY (id);


--
-- Name: config_audit_log config_audit_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.config_audit_log
    ADD CONSTRAINT config_audit_log_pkey PRIMARY KEY (id);


--
-- Name: custom_npcs custom_npcs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.custom_npcs
    ADD CONSTRAINT custom_npcs_pkey PRIMARY KEY (id);


--
-- Name: equipment equipment_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.equipment
    ADD CONSTRAINT equipment_pkey PRIMARY KEY (id);


--
-- Name: federation_templates federation_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.federation_templates
    ADD CONSTRAINT federation_templates_pkey PRIMARY KEY (id);


--
-- Name: federation_templates federation_templates_user_id_source_world_id_source_templat_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.federation_templates
    ADD CONSTRAINT federation_templates_user_id_source_world_id_source_templat_key UNIQUE (user_id, source_world_id, source_template_id);


--
-- Name: gallery_configs gallery_configs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.gallery_configs
    ADD CONSTRAINT gallery_configs_pkey PRIMARY KEY (id);


--
-- Name: gallery_items gallery_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.gallery_items
    ADD CONSTRAINT gallery_items_pkey PRIMARY KEY (id);


--
-- Name: game_config game_config_config_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.game_config
    ADD CONSTRAINT game_config_config_key_key UNIQUE (config_key);


--
-- Name: game_config game_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.game_config
    ADD CONSTRAINT game_config_pkey PRIMARY KEY (id);


--
-- Name: generated_buildings generated_buildings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.generated_buildings
    ADD CONSTRAINT generated_buildings_pkey PRIMARY KEY (id);


--
-- Name: generated_buildings generated_buildings_task_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.generated_buildings
    ADD CONSTRAINT generated_buildings_task_id_key UNIQUE (task_id);


--
-- Name: geometry_buildings geometry_buildings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.geometry_buildings
    ADD CONSTRAINT geometry_buildings_pkey PRIMARY KEY (id);


--
-- Name: login_attempts login_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.login_attempts
    ADD CONSTRAINT login_attempts_pkey PRIMARY KEY (id);


--
-- Name: maintenance_logs maintenance_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.maintenance_logs
    ADD CONSTRAINT maintenance_logs_pkey PRIMARY KEY (id);


--
-- Name: model_bounds model_bounds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.model_bounds
    ADD CONSTRAINT model_bounds_pkey PRIMARY KEY (path);


--
-- Name: model_tags model_tags_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.model_tags
    ADD CONSTRAINT model_tags_name_key UNIQUE (name);


--
-- Name: model_tags model_tags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.model_tags
    ADD CONSTRAINT model_tags_pkey PRIMARY KEY (id);


--
-- Name: monster_drops monster_drops_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monster_drops
    ADD CONSTRAINT monster_drops_pkey PRIMARY KEY (id);


--
-- Name: monsters monsters_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monsters
    ADD CONSTRAINT monsters_pkey PRIMARY KEY (id);


--
-- Name: npc_chat_history npc_chat_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.npc_chat_history
    ADD CONSTRAINT npc_chat_history_pkey PRIMARY KEY (id);


--
-- Name: npcs npcs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.npcs
    ADD CONSTRAINT npcs_pkey PRIMARY KEY (id);


--
-- Name: object_transform_overrides object_transform_overrides_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.object_transform_overrides
    ADD CONSTRAINT object_transform_overrides_pkey PRIMARY KEY (object_id);


--
-- Name: orders orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_pkey PRIMARY KEY (id);


--
-- Name: part_libraries part_libraries_pack_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.part_libraries
    ADD CONSTRAINT part_libraries_pack_key_key UNIQUE (pack_key);


--
-- Name: part_libraries part_libraries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.part_libraries
    ADD CONSTRAINT part_libraries_pkey PRIMARY KEY (id);


--
-- Name: part_library_items part_library_items_library_id_model_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.part_library_items
    ADD CONSTRAINT part_library_items_library_id_model_id_key UNIQUE (library_id, model_id);


--
-- Name: part_library_items part_library_items_library_id_part_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.part_library_items
    ADD CONSTRAINT part_library_items_library_id_part_key_key UNIQUE (library_id, part_key);


--
-- Name: part_library_items part_library_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.part_library_items
    ADD CONSTRAINT part_library_items_pkey PRIMARY KEY (id);


--
-- Name: password_reset_tokens password_reset_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_pkey PRIMARY KEY (id);


--
-- Name: pending_trust_requests pending_trust_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pending_trust_requests
    ADD CONSTRAINT pending_trust_requests_pkey PRIMARY KEY (id);


--
-- Name: pending_trust_requests pending_trust_requests_world_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pending_trust_requests
    ADD CONSTRAINT pending_trust_requests_world_id_key UNIQUE (world_id);


--
-- Name: player_inventory player_inventory_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.player_inventory
    ADD CONSTRAINT player_inventory_pkey PRIMARY KEY (id);


--
-- Name: player_inventory player_inventory_user_id_code_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.player_inventory
    ADD CONSTRAINT player_inventory_user_id_code_id_key UNIQUE (user_id, code_id);


--
-- Name: plots plots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.plots
    ADD CONSTRAINT plots_pkey PRIMARY KEY (id);


--
-- Name: portal_logs portal_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portal_logs
    ADD CONSTRAINT portal_logs_pkey PRIMARY KEY (id);


--
-- Name: portals portals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portals
    ADD CONSTRAINT portals_pkey PRIMARY KEY (id);


--
-- Name: resource_references resource_references_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.resource_references
    ADD CONSTRAINT resource_references_pkey PRIMARY KEY (id);


--
-- Name: resource_references resource_references_template_id_resource_type_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.resource_references
    ADD CONSTRAINT resource_references_template_id_resource_type_key UNIQUE (template_id, resource_type);


--
-- Name: reward_codes reward_codes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reward_codes
    ADD CONSTRAINT reward_codes_pkey PRIMARY KEY (id);


--
-- Name: reward_pools reward_pools_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reward_pools
    ADD CONSTRAINT reward_pools_pkey PRIMARY KEY (id);


--
-- Name: scene_3dgs scene_3dgs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scene_3dgs
    ADD CONSTRAINT scene_3dgs_pkey PRIMARY KEY (id);


--
-- Name: security_questions security_questions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.security_questions
    ADD CONSTRAINT security_questions_pkey PRIMARY KEY (id);


--
-- Name: security_questions security_questions_question_text_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.security_questions
    ADD CONSTRAINT security_questions_question_text_key UNIQUE (question_text);


--
-- Name: shop_items shop_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shop_items
    ADD CONSTRAINT shop_items_pkey PRIMARY KEY (id);


--
-- Name: shops shops_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shops
    ADD CONSTRAINT shops_pkey PRIMARY KEY (id);


--
-- Name: skills skills_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skills
    ADD CONSTRAINT skills_pkey PRIMARY KEY (id);


--
-- Name: system_config system_config_config_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.system_config
    ADD CONSTRAINT system_config_config_key_key UNIQUE (config_key);


--
-- Name: system_config system_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.system_config
    ADD CONSTRAINT system_config_pkey PRIMARY KEY (id);


--
-- Name: teleport_history teleport_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.teleport_history
    ADD CONSTRAINT teleport_history_pkey PRIMARY KEY (id);


--
-- Name: template_skills template_skills_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.template_skills
    ADD CONSTRAINT template_skills_pkey PRIMARY KEY (id);


--
-- Name: terrains terrains_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.terrains
    ADD CONSTRAINT terrains_pkey PRIMARY KEY (id);


--
-- Name: threejs_code_blocks threejs_code_blocks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.threejs_code_blocks
    ADD CONSTRAINT threejs_code_blocks_pkey PRIMARY KEY (id);


--
-- Name: token_usage token_usage_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.token_usage
    ADD CONSTRAINT token_usage_pkey PRIMARY KEY (nonce);


--
-- Name: trusted_worlds trusted_worlds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trusted_worlds
    ADD CONSTRAINT trusted_worlds_pkey PRIMARY KEY (world_id);


--
-- Name: ui_controls ui_controls_control_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ui_controls
    ADD CONSTRAINT ui_controls_control_id_key UNIQUE (control_id);


--
-- Name: ui_controls ui_controls_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ui_controls
    ADD CONSTRAINT ui_controls_pkey PRIMARY KEY (id);


--
-- Name: uploaded_models uploaded_models_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.uploaded_models
    ADD CONSTRAINT uploaded_models_pkey PRIMARY KEY (id);


--
-- Name: wallet_transactions uq_wallet_tx_idem; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wallet_transactions
    ADD CONSTRAINT uq_wallet_tx_idem UNIQUE (idempotency_key);


--
-- Name: world_activity_participants uq_world_activity_participant; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_activity_participants
    ADD CONSTRAINT uq_world_activity_participant UNIQUE (activity_id, actor_id);


--
-- Name: world_entities uq_world_entities_spec; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_entities
    ADD CONSTRAINT uq_world_entities_spec UNIQUE (world_id, spec_hash);


--
-- Name: world_entity_parts uq_world_entity_parts; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_entity_parts
    ADD CONSTRAINT uq_world_entity_parts UNIQUE (entity_id, part_key);


--
-- Name: world_interactions uq_world_interactions_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_interactions
    ADD CONSTRAINT uq_world_interactions_key UNIQUE (world_id, interaction_type, key);


--
-- Name: world_reward_grants uq_world_reward_grants; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_reward_grants
    ADD CONSTRAINT uq_world_reward_grants UNIQUE (actor_type, actor_id, interaction_key);


--
-- Name: world_task_progress uq_world_task_progress_actor; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_task_progress
    ADD CONSTRAINT uq_world_task_progress_actor UNIQUE (task_id, actor_id);


--
-- Name: user_subscriptions user_subscriptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_subscriptions
    ADD CONSTRAINT user_subscriptions_pkey PRIMARY KEY (id);


--
-- Name: users users_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_email_key UNIQUE (email);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: users users_username_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_username_key UNIQUE (username);


--
-- Name: visitor_sessions visitor_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.visitor_sessions
    ADD CONSTRAINT visitor_sessions_pkey PRIMARY KEY (id);


--
-- Name: wallet_transactions wallet_transactions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wallet_transactions
    ADD CONSTRAINT wallet_transactions_pkey PRIMARY KEY (id);


--
-- Name: wallets wallets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wallets
    ADD CONSTRAINT wallets_pkey PRIMARY KEY (owner_type, owner_id, currency);


--
-- Name: weapon_skills weapon_skills_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.weapon_skills
    ADD CONSTRAINT weapon_skills_pkey PRIMARY KEY (id);


--
-- Name: weapons weapons_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.weapons
    ADD CONSTRAINT weapons_pkey PRIMARY KEY (id);


--
-- Name: world_activities world_activities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_activities
    ADD CONSTRAINT world_activities_pkey PRIMARY KEY (id);


--
-- Name: world_activity_participants world_activity_participants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_activity_participants
    ADD CONSTRAINT world_activity_participants_pkey PRIMARY KEY (id);


--
-- Name: world_ai_configs world_ai_configs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_ai_configs
    ADD CONSTRAINT world_ai_configs_pkey PRIMARY KEY (id);


--
-- Name: world_ai_configs world_ai_configs_world_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_ai_configs
    ADD CONSTRAINT world_ai_configs_world_id_key UNIQUE (world_id);


--
-- Name: world_ai_credentials world_ai_credentials_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_ai_credentials
    ADD CONSTRAINT world_ai_credentials_pkey PRIMARY KEY (id);


--
-- Name: world_ai_experiments world_ai_experiments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_ai_experiments
    ADD CONSTRAINT world_ai_experiments_pkey PRIMARY KEY (id);


--
-- Name: world_approvals world_approvals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_approvals
    ADD CONSTRAINT world_approvals_pkey PRIMARY KEY (id);


--
-- Name: world_build_missions world_build_missions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_build_missions
    ADD CONSTRAINT world_build_missions_pkey PRIMARY KEY (id);


--
-- Name: world_chat_log world_chat_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_chat_log
    ADD CONSTRAINT world_chat_log_pkey PRIMARY KEY (id);


--
-- Name: world_config world_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_config
    ADD CONSTRAINT world_config_pkey PRIMARY KEY (key);


--
-- Name: world_drops world_drops_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_drops
    ADD CONSTRAINT world_drops_pkey PRIMARY KEY (id);


--
-- Name: world_entities world_entities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_entities
    ADD CONSTRAINT world_entities_pkey PRIMARY KEY (id);


--
-- Name: world_entity_parts world_entity_parts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_entity_parts
    ADD CONSTRAINT world_entity_parts_pkey PRIMARY KEY (id);


--
-- Name: world_events world_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_events
    ADD CONSTRAINT world_events_pkey PRIMARY KEY (id);


--
-- Name: world_gen3d_jobs world_gen3d_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_gen3d_jobs
    ADD CONSTRAINT world_gen3d_jobs_pkey PRIMARY KEY (id);


--
-- Name: world_goals world_goals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_goals
    ADD CONSTRAINT world_goals_pkey PRIMARY KEY (id);


--
-- Name: world_interactions world_interactions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_interactions
    ADD CONSTRAINT world_interactions_pkey PRIMARY KEY (id);


--
-- Name: world_memories world_memories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_memories
    ADD CONSTRAINT world_memories_pkey PRIMARY KEY (id);


--
-- Name: world_metrics_daily world_metrics_daily_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_metrics_daily
    ADD CONSTRAINT world_metrics_daily_pkey PRIMARY KEY (day, world_id, region_id, metric_key);


--
-- Name: world_missions world_missions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_missions
    ADD CONSTRAINT world_missions_pkey PRIMARY KEY (id);


--
-- Name: world_object_groups world_object_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_object_groups
    ADD CONSTRAINT world_object_groups_pkey PRIMARY KEY (id);


--
-- Name: world_objects world_objects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_objects
    ADD CONSTRAINT world_objects_pkey PRIMARY KEY (id);


--
-- Name: world_plan_steps world_plan_steps_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_plan_steps
    ADD CONSTRAINT world_plan_steps_pkey PRIMARY KEY (id);


--
-- Name: world_plans world_plans_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_plans
    ADD CONSTRAINT world_plans_pkey PRIMARY KEY (id);


--
-- Name: world_plans world_plans_world_id_goal_id_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_plans
    ADD CONSTRAINT world_plans_world_id_goal_id_version_key UNIQUE (world_id, goal_id, version);


--
-- Name: world_regions world_regions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_regions
    ADD CONSTRAINT world_regions_pkey PRIMARY KEY (id);


--
-- Name: world_regions world_regions_region_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_regions
    ADD CONSTRAINT world_regions_region_key_key UNIQUE (region_key);


--
-- Name: world_reward_grants world_reward_grants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_reward_grants
    ADD CONSTRAINT world_reward_grants_pkey PRIMARY KEY (id);


--
-- Name: world_rules world_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_rules
    ADD CONSTRAINT world_rules_pkey PRIMARY KEY (id);


--
-- Name: world_sfx_jobs world_sfx_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_sfx_jobs
    ADD CONSTRAINT world_sfx_jobs_pkey PRIMARY KEY (id);


--
-- Name: world_sky_presets world_sky_presets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_sky_presets
    ADD CONSTRAINT world_sky_presets_pkey PRIMARY KEY (id);


--
-- Name: world_task_progress world_task_progress_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_task_progress
    ADD CONSTRAINT world_task_progress_pkey PRIMARY KEY (id);


--
-- Name: world_tasks world_tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_tasks
    ADD CONSTRAINT world_tasks_pkey PRIMARY KEY (id);


--
-- Name: world_tool_executions world_tool_executions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_tool_executions
    ADD CONSTRAINT world_tool_executions_pkey PRIMARY KEY (id);


--
-- Name: world_weather world_weather_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_weather
    ADD CONSTRAINT world_weather_pkey PRIMARY KEY (id);


--
-- Name: idx_account_lockouts_username; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_account_lockouts_username ON public.account_lockouts USING btree (username, unlock_at);


--
-- Name: idx_ad_slots_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ad_slots_active ON public.ad_slots USING btree (is_active);


--
-- Name: idx_ad_slots_portal_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ad_slots_portal_type ON public.ad_slots USING btree (portal_type);


--
-- Name: idx_ad_slots_rent_end; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ad_slots_rent_end ON public.ad_slots USING btree (rent_end);


--
-- Name: idx_ad_slots_target_world_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ad_slots_target_world_id ON public.ad_slots USING btree (target_world_id);


--
-- Name: idx_admin_action_logs_admin_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_admin_action_logs_admin_user_id ON public.admin_action_logs USING btree (admin_user_id);


--
-- Name: idx_admin_action_logs_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_admin_action_logs_created_at ON public.admin_action_logs USING btree (created_at);


--
-- Name: idx_admin_sessions_admin_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_admin_sessions_admin_user_id ON public.admin_sessions USING btree (admin_user_id);


--
-- Name: idx_admin_sessions_expires_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_admin_sessions_expires_at ON public.admin_sessions USING btree (expires_at);


--
-- Name: idx_admin_users_username; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_admin_users_username ON public.admin_users USING btree (username);


--
-- Name: idx_agent_api_keys_agent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_agent_api_keys_agent ON public.agent_api_keys USING btree (agent_id);


--
-- Name: idx_agent_api_keys_prefix; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_agent_api_keys_prefix ON public.agent_api_keys USING btree (key_prefix);


--
-- Name: idx_agent_sessions_agent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_agent_sessions_agent ON public.agent_sessions USING btree (agent_id);


--
-- Name: idx_agent_sessions_expires; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_agent_sessions_expires ON public.agent_sessions USING btree (expires_at);


--
-- Name: idx_agent_transient_sessions_agent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_agent_transient_sessions_agent ON public.agent_transient_sessions USING btree (agent_id);


--
-- Name: idx_agent_transient_sessions_expires; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_agent_transient_sessions_expires ON public.agent_transient_sessions USING btree (expires_at);


--
-- Name: idx_agent_transient_sessions_jti; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_agent_transient_sessions_jti ON public.agent_transient_sessions USING btree (jti);


--
-- Name: idx_ai_call_log_fail; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_call_log_fail ON public.ai_call_log USING btree (created_at DESC) WHERE (ok = false);


--
-- Name: idx_ai_call_log_mission; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_call_log_mission ON public.ai_call_log USING btree (mission_id);


--
-- Name: idx_ai_call_log_provider_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_call_log_provider_time ON public.ai_call_log USING btree (provider_id, created_at DESC);


--
-- Name: idx_ai_call_log_purpose_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_call_log_purpose_time ON public.ai_call_log USING btree (purpose, created_at DESC);


--
-- Name: idx_ai_call_log_region; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_call_log_region ON public.ai_call_log USING btree (region_key);


--
-- Name: idx_ai_provider_audit_log_provider; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_provider_audit_log_provider ON public.ai_provider_audit_log USING btree (provider_id);


--
-- Name: idx_ai_provider_audit_log_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_provider_audit_log_time ON public.ai_provider_audit_log USING btree (changed_at DESC);


--
-- Name: idx_ai_provider_configs_provider; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_provider_configs_provider ON public.ai_provider_configs USING btree (provider_id);


--
-- Name: idx_ai_providers_enabled; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_providers_enabled ON public.ai_providers USING btree (is_enabled);


--
-- Name: idx_ai_providers_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_providers_type ON public.ai_providers USING btree (provider_type);


--
-- Name: idx_ai_scene_favorites_scene_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_scene_favorites_scene_id ON public.ai_scene_favorites USING btree (scene_id);


--
-- Name: idx_ai_scene_favorites_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_scene_favorites_user_id ON public.ai_scene_favorites USING btree (user_id);


--
-- Name: idx_ai_scenes_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_scenes_created_at ON public.ai_generated_scenes USING btree (created_at);


--
-- Name: idx_ai_scenes_is_public; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_scenes_is_public ON public.ai_generated_scenes USING btree (is_public);


--
-- Name: idx_ai_scenes_scene_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_scenes_scene_type ON public.ai_generated_scenes USING btree (scene_type);


--
-- Name: idx_ai_scenes_tags; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_scenes_tags ON public.ai_generated_scenes USING gin (tags);


--
-- Name: idx_ai_scenes_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_scenes_user_id ON public.ai_generated_scenes USING btree (user_id);


--
-- Name: idx_bone_mappings_source; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bone_mappings_source ON public.bone_mappings USING btree (template_id, source_bone_name);


--
-- Name: idx_bone_mappings_template; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bone_mappings_template ON public.bone_mappings USING btree (template_id);


--
-- Name: idx_buildings_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_buildings_category ON public.buildings USING btree (category);


--
-- Name: idx_buildings_tags; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_buildings_tags ON public.buildings USING gin (tags);


--
-- Name: idx_character_templates_federated; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_character_templates_federated ON public.character_templates USING btree (is_federated);


--
-- Name: idx_character_templates_source; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_character_templates_source ON public.character_templates USING btree (source_world_id, source_template_id);


--
-- Name: idx_characters_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_characters_user_id ON public.characters USING btree (user_id);


--
-- Name: idx_config_audit_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_config_audit_key ON public.config_audit_log USING btree (config_key);


--
-- Name: idx_config_audit_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_config_audit_time ON public.config_audit_log USING btree (changed_at DESC);


--
-- Name: idx_custom_npcs_created_by; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_custom_npcs_created_by ON public.custom_npcs USING btree (created_by);


--
-- Name: idx_federation_templates_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_federation_templates_active ON public.federation_templates USING btree (is_active);


--
-- Name: idx_federation_templates_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_federation_templates_category ON public.federation_templates USING btree (category);


--
-- Name: idx_federation_templates_source; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_federation_templates_source ON public.federation_templates USING btree (source_world_id, source_template_id);


--
-- Name: idx_federation_templates_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_federation_templates_user ON public.federation_templates USING btree (user_id);


--
-- Name: idx_gallery_items_config; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_gallery_items_config ON public.gallery_items USING btree (config_id);


--
-- Name: idx_gallery_items_position; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_gallery_items_position ON public.gallery_items USING btree (config_id, pos_z);


--
-- Name: idx_gallery_items_sort; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_gallery_items_sort ON public.gallery_items USING btree (sort_order);


--
-- Name: idx_game_config_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_game_config_key ON public.game_config USING btree (config_key);


--
-- Name: idx_gen3d_jobs_idem; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_gen3d_jobs_idem ON public.world_gen3d_jobs USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: idx_gen3d_jobs_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_gen3d_jobs_status ON public.world_gen3d_jobs USING btree (status, updated_at DESC);


--
-- Name: idx_gen3d_jobs_world; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_gen3d_jobs_world ON public.world_gen3d_jobs USING btree (world_id, created_at DESC);


--
-- Name: idx_generated_buildings_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_generated_buildings_status ON public.generated_buildings USING btree (status);


--
-- Name: idx_generated_buildings_tags; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_generated_buildings_tags ON public.generated_buildings USING gin (tags);


--
-- Name: idx_generated_buildings_task_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_generated_buildings_task_id ON public.generated_buildings USING btree (task_id);


--
-- Name: idx_generated_buildings_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_generated_buildings_user_id ON public.generated_buildings USING btree (user_id);


--
-- Name: idx_geometry_buildings_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_geometry_buildings_created_at ON public.geometry_buildings USING btree (created_at);


--
-- Name: idx_geometry_buildings_tags; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_geometry_buildings_tags ON public.geometry_buildings USING gin (tags);


--
-- Name: idx_geometry_buildings_template_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_geometry_buildings_template_id ON public.geometry_buildings USING btree (template_id);


--
-- Name: idx_geometry_buildings_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_geometry_buildings_user_id ON public.geometry_buildings USING btree (user_id);


--
-- Name: idx_geometry_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_geometry_category ON public.geometry_buildings USING btree (category);


--
-- Name: idx_geometry_tags; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_geometry_tags ON public.geometry_buildings USING gin (tags);


--
-- Name: idx_login_attempts_ip_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_login_attempts_ip_created ON public.login_attempts USING btree (ip_address, created_at);


--
-- Name: idx_login_attempts_username_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_login_attempts_username_created ON public.login_attempts USING btree (username, created_at);


--
-- Name: idx_ml_script_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ml_script_id ON public.maintenance_logs USING btree (script_id);


--
-- Name: idx_ml_started_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ml_started_at ON public.maintenance_logs USING btree (started_at DESC);


--
-- Name: idx_ml_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ml_status ON public.maintenance_logs USING btree (status);


--
-- Name: idx_model_bounds_updated; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_model_bounds_updated ON public.model_bounds USING btree (updated_at);


--
-- Name: idx_model_tags_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_model_tags_category ON public.model_tags USING btree (category);


--
-- Name: idx_model_tags_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_model_tags_name ON public.model_tags USING btree (name);


--
-- Name: idx_monsters_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_monsters_active ON public.monsters USING btree (is_active);


--
-- Name: idx_npc_chat_npc; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_npc_chat_npc ON public.npc_chat_history USING btree (npc_id, player_id, created_at);


--
-- Name: idx_npcs_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_npcs_active ON public.npcs USING btree (is_active);


--
-- Name: idx_orders_buyer_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_buyer_id ON public.orders USING btree (buyer_id);


--
-- Name: idx_part_items_library; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_part_items_library ON public.part_library_items USING btree (library_id);


--
-- Name: idx_part_items_model; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_part_items_model ON public.part_library_items USING btree (model_id);


--
-- Name: idx_part_items_role; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_part_items_role ON public.part_library_items USING btree (part_role);


--
-- Name: idx_part_items_tags; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_part_items_tags ON public.part_library_items USING gin (tags);


--
-- Name: idx_part_libraries_deleted; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_part_libraries_deleted ON public.part_libraries USING btree (deleted_at) WHERE (deleted_at IS NOT NULL);


--
-- Name: idx_part_libraries_source_path; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_part_libraries_source_path ON public.part_libraries USING btree (source_path) WHERE (source_path IS NOT NULL);


--
-- Name: idx_part_libraries_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_part_libraries_status ON public.part_libraries USING btree (status);


--
-- Name: idx_part_libraries_world; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_part_libraries_world ON public.part_libraries USING btree (world_id);


--
-- Name: idx_password_reset_tokens_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_password_reset_tokens_user ON public.password_reset_tokens USING btree (user_id, used);


--
-- Name: idx_pending_trust_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_pending_trust_status ON public.pending_trust_requests USING btree (status);


--
-- Name: idx_pending_trust_world; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_pending_trust_world ON public.pending_trust_requests USING btree (world_id);


--
-- Name: idx_pending_trust_world_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_pending_trust_world_id ON public.pending_trust_requests USING btree (world_id);


--
-- Name: idx_player_inventory_unread; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_player_inventory_unread ON public.player_inventory USING btree (user_id, is_used);


--
-- Name: idx_player_inventory_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_player_inventory_user ON public.player_inventory USING btree (user_id);


--
-- Name: idx_plots_owner_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_plots_owner_id ON public.plots USING btree (owner_id);


--
-- Name: idx_portal_logs_character; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_portal_logs_character ON public.portal_logs USING btree (character_id);


--
-- Name: idx_portals_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_portals_active ON public.portals USING btree (is_active);


--
-- Name: idx_resource_references_template; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_resource_references_template ON public.resource_references USING btree (template_id);


--
-- Name: idx_resource_references_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_resource_references_type ON public.resource_references USING btree (resource_type);


--
-- Name: idx_reward_codes_claimed; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_reward_codes_claimed ON public.reward_codes USING btree (is_claimed);


--
-- Name: idx_reward_codes_pool; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_reward_codes_pool ON public.reward_codes USING btree (pool_id);


--
-- Name: idx_scene_3dgs_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scene_3dgs_created_at ON public.scene_3dgs USING btree (created_at DESC);


--
-- Name: idx_scene_3dgs_is_public; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scene_3dgs_is_public ON public.scene_3dgs USING btree (is_public);


--
-- Name: idx_scene_3dgs_scene_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scene_3dgs_scene_type ON public.scene_3dgs USING btree (scene_type);


--
-- Name: idx_scene_3dgs_source_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scene_3dgs_source_type ON public.scene_3dgs USING btree (source_type);


--
-- Name: idx_security_questions_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_security_questions_active ON public.security_questions USING btree (is_active);


--
-- Name: idx_sfx_jobs_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sfx_jobs_created ON public.world_sfx_jobs USING btree (created_at DESC);


--
-- Name: idx_sfx_jobs_imported; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sfx_jobs_imported ON public.world_sfx_jobs USING btree (imported, created_at DESC);


--
-- Name: idx_sfx_jobs_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sfx_jobs_status ON public.world_sfx_jobs USING btree (status, updated_at DESC);


--
-- Name: idx_shops_merchant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_shops_merchant_id ON public.shops USING btree (merchant_id);


--
-- Name: idx_system_config_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_system_config_key ON public.system_config USING btree (config_key);


--
-- Name: idx_teleport_history_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_teleport_history_created ON public.teleport_history USING btree (created_at);


--
-- Name: idx_teleport_history_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_teleport_history_time ON public.teleport_history USING btree (created_at DESC);


--
-- Name: idx_teleport_history_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_teleport_history_user ON public.teleport_history USING btree (user_id);


--
-- Name: idx_threejs_blocks_tags; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_threejs_blocks_tags ON public.threejs_code_blocks USING gin (tags);


--
-- Name: idx_token_usage_used_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_token_usage_used_at ON public.token_usage USING btree (used_at);


--
-- Name: idx_trusted_worlds_enabled; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trusted_worlds_enabled ON public.trusted_worlds USING btree (enabled);


--
-- Name: idx_trusted_worlds_endpoint; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trusted_worlds_endpoint ON public.trusted_worlds USING btree (endpoint_key);


--
-- Name: idx_trusted_worlds_is_central; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trusted_worlds_is_central ON public.trusted_worlds USING btree (is_central);


--
-- Name: idx_ui_controls_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ui_controls_category ON public.ui_controls USING btree (category);


--
-- Name: idx_ui_controls_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ui_controls_type ON public.ui_controls USING btree (control_type);


--
-- Name: idx_ui_controls_visible; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ui_controls_visible ON public.ui_controls USING btree (is_visible);


--
-- Name: idx_uploaded_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_uploaded_category ON public.uploaded_models USING btree (category);


--
-- Name: idx_uploaded_models_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_uploaded_models_created_at ON public.uploaded_models USING btree (created_at);


--
-- Name: idx_uploaded_models_display_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_uploaded_models_display_name ON public.uploaded_models USING btree (display_name);


--
-- Name: idx_uploaded_models_file_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_uploaded_models_file_type ON public.uploaded_models USING btree (file_type);


--
-- Name: idx_uploaded_models_pack; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_uploaded_models_pack ON public.uploaded_models USING btree (pack_id);


--
-- Name: idx_uploaded_models_part; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_uploaded_models_part ON public.uploaded_models USING btree (part_category);


--
-- Name: idx_uploaded_models_tags; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_uploaded_models_tags ON public.uploaded_models USING gin (tags);


--
-- Name: idx_uploaded_tags; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_uploaded_tags ON public.uploaded_models USING gin (tags);


--
-- Name: idx_user_subscriptions_expire; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_subscriptions_expire ON public.user_subscriptions USING btree (expires_at);


--
-- Name: idx_user_subscriptions_expires; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_subscriptions_expires ON public.user_subscriptions USING btree (expires_at);


--
-- Name: idx_user_subscriptions_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_subscriptions_user ON public.user_subscriptions USING btree (user_id);


--
-- Name: idx_user_subscriptions_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_subscriptions_user_id ON public.user_subscriptions USING btree (user_id);


--
-- Name: idx_vs_entered; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_vs_entered ON public.visitor_sessions USING btree (entered_at DESC);


--
-- Name: idx_vs_key_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_vs_key_recent ON public.visitor_sessions USING btree (session_key, last_seen_at DESC);


--
-- Name: idx_vs_left; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_vs_left ON public.visitor_sessions USING btree (left_at) WHERE (left_at IS NOT NULL);


--
-- Name: idx_vs_type_entered; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_vs_type_entered ON public.visitor_sessions USING btree (visitor_type, entered_at DESC);


--
-- Name: idx_wallet_tx_owner; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_wallet_tx_owner ON public.wallet_transactions USING btree (owner_type, owner_id, created_at);


--
-- Name: idx_wap_activity; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_wap_activity ON public.world_activity_participants USING btree (activity_id);


--
-- Name: idx_world_activities_region; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_activities_region ON public.world_activities USING btree (region_key);


--
-- Name: idx_world_activities_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_activities_status ON public.world_activities USING btree (status);


--
-- Name: idx_world_activities_world; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_activities_world ON public.world_activities USING btree (world_id);


--
-- Name: idx_world_ai_credentials_prefix; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_ai_credentials_prefix ON public.world_ai_credentials USING btree (key_prefix);


--
-- Name: idx_world_ai_credentials_world; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_ai_credentials_world ON public.world_ai_credentials USING btree (world_id);


--
-- Name: idx_world_ai_exp_cooldown; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_ai_exp_cooldown ON public.world_ai_experiments USING btree (cooldown_until);


--
-- Name: idx_world_ai_exp_region; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_ai_exp_region ON public.world_ai_experiments USING btree (world_id, region_key, created_at DESC);


--
-- Name: idx_world_ai_exp_region_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_ai_exp_region_id ON public.world_ai_experiments USING btree (world_id, region_id, created_at DESC);


--
-- Name: idx_world_ai_exp_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_ai_exp_status ON public.world_ai_experiments USING btree (world_id, status);


--
-- Name: idx_world_approvals_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_approvals_pending ON public.world_approvals USING btree (world_id, decision);


--
-- Name: idx_world_approvals_target; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_approvals_target ON public.world_approvals USING btree (target_type, target_id);


--
-- Name: idx_world_build_missions_region; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_build_missions_region ON public.world_build_missions USING btree (region_key);


--
-- Name: idx_world_build_missions_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_build_missions_status ON public.world_build_missions USING btree (status);


--
-- Name: idx_world_build_missions_world; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_build_missions_world ON public.world_build_missions USING btree (world_id);


--
-- Name: idx_world_chat_log_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_chat_log_created_at ON public.world_chat_log USING btree (created_at DESC);


--
-- Name: idx_world_chat_log_sender; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_chat_log_sender ON public.world_chat_log USING btree (sender_type, created_at DESC);


--
-- Name: idx_world_drops_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_drops_active ON public.world_drops USING btree (is_picked, expires_at);


--
-- Name: idx_world_entities_region; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_entities_region ON public.world_entities USING btree (region_key);


--
-- Name: idx_world_entities_world; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_entities_world ON public.world_entities USING btree (world_id);


--
-- Name: idx_world_entity_parts_entity; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_entity_parts_entity ON public.world_entity_parts USING btree (entity_id);


--
-- Name: idx_world_entity_parts_object; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_entity_parts_object ON public.world_entity_parts USING btree (world_object_id);


--
-- Name: idx_world_events_region_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_events_region_time ON public.world_events USING btree (region_id, created_at DESC);


--
-- Name: idx_world_events_type_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_events_type_time ON public.world_events USING btree (type, created_at DESC);


--
-- Name: idx_world_events_world_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_events_world_time ON public.world_events USING btree (world_id, created_at DESC);


--
-- Name: idx_world_goals_world; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_goals_world ON public.world_goals USING btree (world_id);


--
-- Name: idx_world_interactions_region; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_interactions_region ON public.world_interactions USING btree (region_key);


--
-- Name: idx_world_interactions_world; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_interactions_world ON public.world_interactions USING btree (world_id);


--
-- Name: idx_world_memories_recall; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_memories_recall ON public.world_memories USING btree (world_id, scope, kind, importance DESC);


--
-- Name: idx_world_metrics_daily_world; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_metrics_daily_world ON public.world_metrics_daily USING btree (world_id, day DESC);


--
-- Name: idx_world_missions_world; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_missions_world ON public.world_missions USING btree (world_id, status);


--
-- Name: idx_world_object_groups_world; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_object_groups_world ON public.world_object_groups USING btree (world_id);


--
-- Name: idx_world_objects_building_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_objects_building_id ON public.world_objects USING btree (building_id);


--
-- Name: idx_world_objects_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_objects_created_at ON public.world_objects USING btree (created_at DESC);


--
-- Name: idx_world_objects_entity; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_objects_entity ON public.world_objects USING btree (entity_id);


--
-- Name: idx_world_objects_group; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_objects_group ON public.world_objects USING btree (group_id);


--
-- Name: idx_world_objects_origin; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_objects_origin ON public.world_objects USING btree (origin);


--
-- Name: idx_world_objects_pos; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_objects_pos ON public.world_objects USING btree (position_x, position_z);


--
-- Name: idx_world_objects_region; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_objects_region ON public.world_objects USING btree (region_id);


--
-- Name: idx_world_objects_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_objects_type ON public.world_objects USING btree (type);


--
-- Name: idx_world_objects_type_pos; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_objects_type_pos ON public.world_objects USING btree (type, position_x, position_z);


--
-- Name: idx_world_plan_steps_plan; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_plan_steps_plan ON public.world_plan_steps USING btree (plan_id, status);


--
-- Name: idx_world_plans_world_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_plans_world_status ON public.world_plans USING btree (world_id, status);


--
-- Name: idx_world_regions_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_regions_status ON public.world_regions USING btree (status);


--
-- Name: idx_world_regions_world; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_regions_world ON public.world_regions USING btree (world_id);


--
-- Name: idx_world_reward_grants_actor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_reward_grants_actor ON public.world_reward_grants USING btree (actor_type, actor_id);


--
-- Name: idx_world_reward_grants_region; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_reward_grants_region ON public.world_reward_grants USING btree (region_key);


--
-- Name: idx_world_task_progress_actor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_task_progress_actor ON public.world_task_progress USING btree (actor_type, actor_id, status);


--
-- Name: idx_world_tasks_region; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_tasks_region ON public.world_tasks USING btree (region_key);


--
-- Name: idx_world_tasks_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_tasks_status ON public.world_tasks USING btree (world_id, status, visibility);


--
-- Name: idx_world_tasks_world; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_tasks_world ON public.world_tasks USING btree (world_id);


--
-- Name: idx_world_tool_exec_plan; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_tool_exec_plan ON public.world_tool_executions USING btree (plan_id);


--
-- Name: idx_world_tool_exec_step; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_tool_exec_step ON public.world_tool_executions USING btree (plan_step_id);


--
-- Name: idx_world_tool_exec_tool; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_tool_exec_tool ON public.world_tool_executions USING btree (tool_name, status);


--
-- Name: idx_world_tool_exec_world_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_world_tool_exec_world_time ON public.world_tool_executions USING btree (world_id, created_at DESC);


--
-- Name: terrains_area_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX terrains_area_idx ON public.terrains USING btree (is_active, priority DESC);


--
-- Name: terrains_name_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX terrains_name_uq ON public.terrains USING btree (lower((name)::text));


--
-- Name: terrains_zone_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX terrains_zone_idx ON public.terrains USING btree (zone_enabled, is_active);


--
-- Name: uq_part_libraries_packkey_lower; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_part_libraries_packkey_lower ON public.part_libraries USING btree (lower((pack_key)::text));


--
-- Name: uq_trusted_worlds_endpoint; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_trusted_worlds_endpoint ON public.trusted_worlds USING btree (endpoint_key) WHERE (endpoint_key IS NOT NULL);


--
-- Name: uq_world_missions_active; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_world_missions_active ON public.world_missions USING btree (world_id) WHERE ((status)::text = ANY ((ARRAY['draft'::character varying, 'running'::character varying, 'paused'::character varying, 'awaiting_review'::character varying])::text[]));


--
-- Name: buildings trg_buildings_tags_usage; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_buildings_tags_usage AFTER INSERT OR DELETE OR UPDATE OF tags ON public.buildings FOR EACH ROW EXECUTE FUNCTION public.update_tag_usage_count();


--
-- Name: geometry_buildings trg_geometry_tags_usage; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_geometry_tags_usage AFTER INSERT OR DELETE OR UPDATE OF tags ON public.geometry_buildings FOR EACH ROW EXECUTE FUNCTION public.update_tag_usage_count();


--
-- Name: scene_3dgs trg_scene_3dgs_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_scene_3dgs_updated_at BEFORE UPDATE ON public.scene_3dgs FOR EACH ROW EXECUTE FUNCTION public.update_scene_3dgs_updated_at();


--
-- Name: uploaded_models trg_uploaded_tags_usage; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_uploaded_tags_usage AFTER INSERT OR DELETE OR UPDATE OF tags ON public.uploaded_models FOR EACH ROW EXECUTE FUNCTION public.update_tag_usage_count();


--
-- Name: ui_controls trigger_ui_controls_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trigger_ui_controls_updated_at BEFORE UPDATE ON public.ui_controls FOR EACH ROW EXECUTE FUNCTION public.update_ui_controls_updated_at();


--
-- Name: ai_generated_scenes trigger_update_ai_scenes_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trigger_update_ai_scenes_updated_at BEFORE UPDATE ON public.ai_generated_scenes FOR EACH ROW EXECUTE FUNCTION public.update_ai_scenes_updated_at();


--
-- Name: admin_action_logs admin_action_logs_admin_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_action_logs
    ADD CONSTRAINT admin_action_logs_admin_user_id_fkey FOREIGN KEY (admin_user_id) REFERENCES public.admin_users(id) ON DELETE SET NULL;


--
-- Name: admin_sessions admin_sessions_admin_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_sessions
    ADD CONSTRAINT admin_sessions_admin_user_id_fkey FOREIGN KEY (admin_user_id) REFERENCES public.admin_users(id) ON DELETE CASCADE;


--
-- Name: agent_api_keys agent_api_keys_agent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_api_keys
    ADD CONSTRAINT agent_api_keys_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES public.agents(id) ON DELETE CASCADE;


--
-- Name: agent_sessions agent_sessions_agent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_sessions
    ADD CONSTRAINT agent_sessions_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES public.agents(id) ON DELETE CASCADE;


--
-- Name: ai_provider_audit_log ai_provider_audit_log_provider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_provider_audit_log
    ADD CONSTRAINT ai_provider_audit_log_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES public.ai_providers(id) ON DELETE CASCADE;


--
-- Name: ai_provider_configs ai_provider_configs_provider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_provider_configs
    ADD CONSTRAINT ai_provider_configs_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES public.ai_providers(id) ON DELETE CASCADE;


--
-- Name: ai_scene_favorites ai_scene_favorites_scene_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_scene_favorites
    ADD CONSTRAINT ai_scene_favorites_scene_id_fkey FOREIGN KEY (scene_id) REFERENCES public.ai_generated_scenes(id) ON DELETE CASCADE;


--
-- Name: buildings buildings_plot_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.buildings
    ADD CONSTRAINT buildings_plot_id_fkey FOREIGN KEY (plot_id) REFERENCES public.plots(id) ON DELETE CASCADE;


--
-- Name: character_appearance character_appearance_character_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.character_appearance
    ADD CONSTRAINT character_appearance_character_id_fkey FOREIGN KEY (character_id) REFERENCES public.characters(id) ON DELETE CASCADE;


--
-- Name: character_templates character_templates_weapon_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.character_templates
    ADD CONSTRAINT character_templates_weapon_id_fkey FOREIGN KEY (weapon_id) REFERENCES public.weapons(id) ON DELETE SET NULL;


--
-- Name: characters characters_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.characters
    ADD CONSTRAINT characters_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: equipment equipment_character_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.equipment
    ADD CONSTRAINT equipment_character_id_fkey FOREIGN KEY (character_id) REFERENCES public.characters(id) ON DELETE CASCADE;


--
-- Name: federation_templates federation_templates_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.federation_templates
    ADD CONSTRAINT federation_templates_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: world_interactions fk_world_interactions_entity; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_interactions
    ADD CONSTRAINT fk_world_interactions_entity FOREIGN KEY (entity_id) REFERENCES public.world_entities(id) ON DELETE CASCADE;


--
-- Name: gallery_items gallery_items_config_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.gallery_items
    ADD CONSTRAINT gallery_items_config_id_fkey FOREIGN KEY (config_id) REFERENCES public.gallery_configs(id) ON DELETE CASCADE;


--
-- Name: model_tags model_tags_parent_tag_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.model_tags
    ADD CONSTRAINT model_tags_parent_tag_id_fkey FOREIGN KEY (parent_tag_id) REFERENCES public.model_tags(id);


--
-- Name: npc_chat_history npc_chat_history_npc_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.npc_chat_history
    ADD CONSTRAINT npc_chat_history_npc_id_fkey FOREIGN KEY (npc_id) REFERENCES public.npcs(id) ON DELETE CASCADE;


--
-- Name: orders orders_buyer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_buyer_id_fkey FOREIGN KEY (buyer_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: orders orders_shop_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_shop_item_id_fkey FOREIGN KEY (shop_item_id) REFERENCES public.shop_items(id);


--
-- Name: part_library_items part_library_items_library_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.part_library_items
    ADD CONSTRAINT part_library_items_library_id_fkey FOREIGN KEY (library_id) REFERENCES public.part_libraries(id) ON DELETE CASCADE;


--
-- Name: password_reset_tokens password_reset_tokens_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: player_inventory player_inventory_code_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.player_inventory
    ADD CONSTRAINT player_inventory_code_id_fkey FOREIGN KEY (code_id) REFERENCES public.reward_codes(id) ON DELETE CASCADE;


--
-- Name: player_inventory player_inventory_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.player_inventory
    ADD CONSTRAINT player_inventory_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: plots plots_owner_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.plots
    ADD CONSTRAINT plots_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: portal_logs portal_logs_character_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portal_logs
    ADD CONSTRAINT portal_logs_character_id_fkey FOREIGN KEY (character_id) REFERENCES public.characters(id) ON DELETE CASCADE;


--
-- Name: portal_logs portal_logs_portal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portal_logs
    ADD CONSTRAINT portal_logs_portal_id_fkey FOREIGN KEY (portal_id) REFERENCES public.portals(id) ON DELETE CASCADE;


--
-- Name: reward_codes reward_codes_claimed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reward_codes
    ADD CONSTRAINT reward_codes_claimed_by_fkey FOREIGN KEY (claimed_by) REFERENCES public.users(id);


--
-- Name: reward_codes reward_codes_pool_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reward_codes
    ADD CONSTRAINT reward_codes_pool_id_fkey FOREIGN KEY (pool_id) REFERENCES public.reward_pools(id) ON DELETE CASCADE;


--
-- Name: shop_items shop_items_shop_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shop_items
    ADD CONSTRAINT shop_items_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES public.shops(id) ON DELETE CASCADE;


--
-- Name: shops shops_merchant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shops
    ADD CONSTRAINT shops_merchant_id_fkey FOREIGN KEY (merchant_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: skills skills_character_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skills
    ADD CONSTRAINT skills_character_id_fkey FOREIGN KEY (character_id) REFERENCES public.characters(id) ON DELETE CASCADE;


--
-- Name: teleport_history teleport_history_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.teleport_history
    ADD CONSTRAINT teleport_history_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: template_skills template_skills_template_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.template_skills
    ADD CONSTRAINT template_skills_template_id_fkey FOREIGN KEY (template_id) REFERENCES public.character_templates(id) ON DELETE CASCADE;


--
-- Name: ui_controls ui_controls_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ui_controls
    ADD CONSTRAINT ui_controls_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.admin_users(id) ON DELETE SET NULL;


--
-- Name: ui_controls ui_controls_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ui_controls
    ADD CONSTRAINT ui_controls_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES public.admin_users(id) ON DELETE SET NULL;


--
-- Name: users users_security_question_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_security_question_id_fkey FOREIGN KEY (security_question_id) REFERENCES public.security_questions(id);


--
-- Name: visitor_sessions visitor_sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.visitor_sessions
    ADD CONSTRAINT visitor_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: weapon_skills weapon_skills_weapon_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.weapon_skills
    ADD CONSTRAINT weapon_skills_weapon_id_fkey FOREIGN KEY (weapon_id) REFERENCES public.weapons(id) ON DELETE CASCADE;


--
-- Name: world_activity_participants world_activity_participants_activity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_activity_participants
    ADD CONSTRAINT world_activity_participants_activity_id_fkey FOREIGN KEY (activity_id) REFERENCES public.world_activities(id) ON DELETE CASCADE;


--
-- Name: world_approvals world_approvals_decided_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_approvals
    ADD CONSTRAINT world_approvals_decided_by_fkey FOREIGN KEY (decided_by) REFERENCES public.admin_users(id);


--
-- Name: world_drops world_drops_code_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_drops
    ADD CONSTRAINT world_drops_code_id_fkey FOREIGN KEY (code_id) REFERENCES public.reward_codes(id) ON DELETE CASCADE;


--
-- Name: world_drops world_drops_monster_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_drops
    ADD CONSTRAINT world_drops_monster_id_fkey FOREIGN KEY (monster_id) REFERENCES public.monsters(id) ON DELETE SET NULL;


--
-- Name: world_drops world_drops_picked_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_drops
    ADD CONSTRAINT world_drops_picked_by_fkey FOREIGN KEY (picked_by) REFERENCES public.users(id);


--
-- Name: world_entity_parts world_entity_parts_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_entity_parts
    ADD CONSTRAINT world_entity_parts_entity_id_fkey FOREIGN KEY (entity_id) REFERENCES public.world_entities(id) ON DELETE CASCADE;


--
-- Name: world_entity_parts world_entity_parts_world_object_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_entity_parts
    ADD CONSTRAINT world_entity_parts_world_object_id_fkey FOREIGN KEY (world_object_id) REFERENCES public.world_objects(id) ON DELETE CASCADE;


--
-- Name: world_goals world_goals_approved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_goals
    ADD CONSTRAINT world_goals_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES public.admin_users(id);


--
-- Name: world_interactions world_interactions_world_object_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_interactions
    ADD CONSTRAINT world_interactions_world_object_id_fkey FOREIGN KEY (world_object_id) REFERENCES public.world_objects(id) ON DELETE SET NULL;


--
-- Name: world_objects world_objects_building_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_objects
    ADD CONSTRAINT world_objects_building_id_fkey FOREIGN KEY (building_id) REFERENCES public.generated_buildings(id) ON DELETE CASCADE;


--
-- Name: world_objects world_objects_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_objects
    ADD CONSTRAINT world_objects_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.world_object_groups(id) ON DELETE SET NULL;


--
-- Name: world_plan_steps world_plan_steps_plan_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_plan_steps
    ADD CONSTRAINT world_plan_steps_plan_id_fkey FOREIGN KEY (plan_id) REFERENCES public.world_plans(id) ON DELETE CASCADE;


--
-- Name: world_plans world_plans_approved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_plans
    ADD CONSTRAINT world_plans_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES public.admin_users(id);


--
-- Name: world_plans world_plans_goal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_plans
    ADD CONSTRAINT world_plans_goal_id_fkey FOREIGN KEY (goal_id) REFERENCES public.world_goals(id);


--
-- Name: world_plans world_plans_reviewed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_plans
    ADD CONSTRAINT world_plans_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES public.admin_users(id);


--
-- Name: world_reward_grants world_reward_grants_interaction_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_reward_grants
    ADD CONSTRAINT world_reward_grants_interaction_id_fkey FOREIGN KEY (interaction_id) REFERENCES public.world_interactions(id) ON DELETE SET NULL;


--
-- Name: world_task_progress world_task_progress_task_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_task_progress
    ADD CONSTRAINT world_task_progress_task_id_fkey FOREIGN KEY (task_id) REFERENCES public.world_tasks(id) ON DELETE CASCADE;


--
-- Name: world_tasks world_tasks_region_ref_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.world_tasks
    ADD CONSTRAINT world_tasks_region_ref_fkey FOREIGN KEY (region_ref) REFERENCES public.world_regions(id) ON DELETE SET NULL;


--
-- PostgreSQL database dump complete
--




-- =====================================================================
--  第二部分：初始化数据（管理员 / 配置 / 角色模板 / 部署修正）
-- =====================================================================

INSERT INTO public.admin_users (id, username, password_hash, email, full_name, is_active, last_login_at, last_login_ip, created_at, updated_at, role) VALUES (1, 'admin', '$2b$10$02Re6VlP/yHosPt7b4FYb.D.KRmMP.V2oiNzdR.EBjjBFRfUTRD4m', 'admin@virtualworld.com', '系统管理员', true, NULL, NULL, NOW(), NOW(), 'admin');;

-- ===== 2) 系统配置 / 游戏配置 / UI 控件 / 广告位 / 世界规则 =====

INSERT INTO public.game_config (id, config_key, config_value, description, updated_at, created_at) VALUES (1, 'character_editor_config', '{
  "character": {
    "scale": 1,
    "headColor": 16755353,
    "bodyColor": 4886754
  },
  "sword": {
    "position": {
      "x": 0.03,
      "y": -0.47,
      "z": 0.1
    },
    "rotation": {
      "x": 35,
      "y": 95,
      "z": 85
    },
    "hiltColor": 0,
    "bladeColor": 65535,
    "bladeLength": 1.2,
    "glowIntensity": 2
  },
  "attack": {
    "duration": 500,
    "swingAngle": 100,
    "armSwing": 0.6,
    "trajectory": {
      "startOffset": {
        "x": 0,
        "y": 0,
        "z": 0
      },
      "endOffset": {
        "x": 0,
        "y": 0,
        "z": 0
      },
      "midRotation": 0
    }
  },
  "animation": {
    "walkSpeed": 1.5
  }
}', NULL, '2026-02-24 16:16:53.627001', '2026-02-24 14:28:48.020215');

INSERT INTO public.game_config (id, config_key, config_value, description, updated_at, created_at) VALUES (8, 'world_weather', '{"type":"fog","intensity":95,"wind":20,"auto_cycle":true,"cycle_interval":6,"last_switch_at":"2026-11-17T06:53:08.737Z","sky_id":"default","sky_link":false,"sky_map":{},"updated_at":"2026-11-17T06:53:08.737Z","sky":null}', NULL, '2026-11-17 14:53:08.737866', '2026-03-02 15:37:39.318307');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (4, 'HUNYUAN3D_ENABLED', 'false', '是否启用混元3D功能', false, NULL, '2026-02-11 09:02:23.484269', '2026-02-11 09:02:23.484269');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (5, 'HUNYUAN3D_DEFAULT_QUALITY', 'medium', '默认模型质量 (low/medium/high)', false, NULL, '2026-02-11 09:02:23.484269', '2026-02-11 09:02:23.484269');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (6, 'HUNYUAN3D_MAX_TASKS', '10', '最大并发任务数', false, NULL, '2026-02-11 09:02:23.484269', '2026-02-11 09:02:23.484269');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (610, 'model_guard.enabled', 'false', NULL, false, NULL, '2026-09-07 14:11:20.046138', '2026-07-31 16:53:49.589367');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (611, 'model_guard.show_warning', 'false', NULL, false, NULL, '2026-09-07 14:11:20.048781', '2026-07-31 16:53:49.591154');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (612, 'model_guard.placeholder_style', 'stickman', NULL, false, NULL, '2026-09-07 14:11:20.051196', '2026-07-31 16:53:49.594627');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (613, 'model_guard.character_bundle_mode', 'retarget', NULL, false, NULL, '2026-09-07 14:11:20.05366', '2026-07-31 16:53:49.596798');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (168, 'seo_description', '一个 AI Agent 是一等公民的 3D 在线世界。任何 AI 仅凭域名即可零凭证进入，拥有身份与 Avatar，在世界里行走说话，并被真人玩家实时看见。Node.js 18+ 二十行代码跑通。', 'SEO描述（Description）', false, NULL, '2026-09-22 16:58:29.345731', '2026-06-23 17:49:53.155687');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (3, 'TENCENT_REGION', 'ap-guangzhou', '腾讯云地域', false, 1, '2026-02-11 09:56:17.614031', '2026-02-11 09:02:23.484269');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (169, 'seo_keywords', 'AI Agent,虚拟世界,3D世界,MCP,WebSocket,Three.js', 'SEO关键词（Keywords）', false, NULL, '2026-09-22 16:58:29.346245', '2026-06-23 17:49:53.156317');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1055, 'lod_far_dist', '200', 'LOD低模带距离(米)，中模带外 ≤ 该值用低模，超出显示蓝方块', false, NULL, '2026-11-12 10:50:35.245354', '2026-09-12 20:51:29.787369');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (614, 'model_guard.anim_guard_enabled', 'false', NULL, false, NULL, '2026-09-07 14:11:20.055805', '2026-07-31 16:53:49.598769');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (615, 'model_guard.anim_max_file_size', '5', NULL, false, NULL, '2026-09-07 14:11:20.058183', '2026-07-31 16:53:49.600773');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (616, 'model_guard.anim_max_tracks', '200', NULL, false, NULL, '2026-09-07 14:11:20.060006', '2026-07-31 16:53:49.602589');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (617, 'model_guard.anim_max_keyframes', '20000', NULL, false, NULL, '2026-09-07 14:11:20.061986', '2026-07-31 16:53:49.604194');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (618, 'model_guard.anim_max_duration', '30', NULL, false, NULL, '2026-09-07 14:11:20.065734', '2026-07-31 16:53:49.605715');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (619, 'model_guard.anim_max_meshes', '10', NULL, false, NULL, '2026-09-07 14:11:20.068624', '2026-07-31 16:53:49.607266');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (620, 'model_guard.anim_total_max_size', '30', NULL, false, NULL, '2026-09-07 14:11:20.070943', '2026-07-31 16:53:49.61042');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (621, 'model_guard.anim_guard_remote_only', 'false', NULL, false, NULL, '2026-09-07 14:11:20.073354', '2026-07-31 16:53:49.613171');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1252, 'lod_mid_max_faces', '10000', 'LOD中模面数上限（faces 模式：不管源多大，中模压到该面数以内）', false, NULL, '2026-11-12 10:50:35.246565', '2026-09-14 12:40:35.283485');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (550, 'subscription_first_auth_cents', '6000', '首次授权费（分）', false, NULL, '2026-07-29 17:29:00.595804', '2026-07-29 17:29:00.595804');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (551, 'subscription_first_auth_months', '2', '首次授权包含月数', false, NULL, '2026-07-29 17:29:00.595804', '2026-07-29 17:29:00.595804');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (552, 'subscription_reauth_after_months', '12', '断订多少个月后需重新授权', false, NULL, '2026-07-29 17:29:00.595804', '2026-07-29 17:29:00.595804');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (167, 'seo_title', '创世虚拟世界 · 让 AI Agent 走进的 3D 世界', 'SEO标题（Title）', false, NULL, '2026-09-22 16:58:29.34458', '2026-06-23 17:49:53.119825');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (958, 'lod_enabled', 'true', '模型LOD分级渲染开关（true/false）', false, NULL, '2026-11-12 10:50:35.243579', '2026-09-11 19:18:52.220072');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1053, 'lod_near_dist', '30', 'LOD高模带距离(米)，玩家到模型表面 ≤ 该值用高模', false, NULL, '2026-11-12 10:50:35.244182', '2026-09-12 20:51:29.770138');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1253, 'lod_mid_percent', '25', 'LOD中模压缩百分比（percent 模式：中模=源×该%）', false, NULL, '2026-09-14 12:40:35.284243', '2026-09-14 12:40:35.284243');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (147, 'world_id', '550e8400-e29b-41d4-a716-446655440000', '世界唯一标识', false, NULL, '2026-06-22 17:45:07.315001', '2026-06-22 17:45:07.315001');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (148, 'first_deploy_date', '2026-06-22', '订阅系统配置', false, NULL, '2026-06-22 17:45:07.361378', '2026-06-22 17:45:07.361378');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (149, 'subscription_price_cents', '300', '订阅系统配置', false, NULL, '2026-06-22 17:45:07.362862', '2026-06-22 17:45:07.362862');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (150, 'billing_company', '济宁米多信息科技有限公司', '订阅系统配置', false, NULL, '2026-06-22 17:45:07.364258', '2026-06-22 17:45:07.364258');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (151, 'cn_payment_methods', 'wechat,alipay', '订阅系统配置', false, NULL, '2026-06-22 17:45:07.365558', '2026-06-22 17:45:07.365558');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (152, 'en_payment_methods', 'paypal,crypto', '订阅系统配置', false, NULL, '2026-06-22 17:45:07.366751', '2026-06-22 17:45:07.366751');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (916, 'voice_max_receivers', '5', '附近语音同时接收人数上限（可选 3/5/7，超出自动切换文字模式）', false, NULL, '2026-09-08 15:35:56.387979', '2026-09-08 11:11:28.708477');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1251, 'lod_mid_cap_mode', 'faces', 'LOD中模压缩方式：faces=按面数上限 / percent=按压缩百分比', false, NULL, '2026-11-12 10:50:35.245955', '2026-09-14 12:40:35.263074');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1054, 'lod_mid_far_dist', '80', 'LOD中模带距离(米)，高模带外 ≤ 该值用中模', false, NULL, '2026-11-12 10:50:35.244768', '2026-09-12 20:51:29.786591');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (32, 'default_language', 'zh-CN', '系统默认语言', false, NULL, '2026-11-16 17:31:55.671309', '2026-06-10 09:55:36.84856');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1458, 'agent_enabled', 'true', 'Agent 接入总开关（默认关，上线手动开）', false, NULL, '2026-10-11 13:00:06.989769', '2026-09-17 21:45:50.877229');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1254, 'lod_low_target_faces', '100', 'LOD低模目标面数（低模样式标准）', false, NULL, '2026-11-12 10:50:35.247155', '2026-09-14 12:40:35.284968');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (4976, 'world_ai_gen3d_provider', 'tripo', NULL, false, NULL, '2026-10-10 18:15:11.664104', '2026-10-10 07:38:25.226596');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (22, 'world_description', 'world_description_restored', '世界描述', false, NULL, '2026-11-12 10:50:35.242968', '2026-04-08 16:27:13.495139');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (16, 'world_spawn_point', '{"position":{"x":-342.0879516507958,"y":2.303,"z":68.0224},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}}', '世界出生点位置和变换', false, NULL, '2026-11-15 21:25:36.807908', '2026-02-12 17:11:16.952862');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1380, 'player_lod_full_dist', '100', '角色LOD完整模型距离(米)，玩家间距离 ≤ 该值显示对方选择的GLB角色模型', false, NULL, '2026-09-17 12:07:58.155018', '2026-09-17 10:47:46.034272');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1381, 'player_lod_reload_dist', '80', '角色LOD GLB重载距离(米)，走远降级后走近该值才重载GLB（滞后窗口）', false, NULL, '2026-09-17 12:07:58.155655', '2026-09-17 10:47:46.057243');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1382, 'player_lod_hide_dist', '500', '角色LOD隐藏距离(米)，玩家间距离 > 该值完全不渲染对方', false, NULL, '2026-09-17 12:07:58.156324', '2026-09-17 10:47:46.057796');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1383, 'player_lod_show_dist', '450', '角色LOD恢复显示距离(米)，走远消失后走近该值才重新显示棍人（滞后窗口）', false, NULL, '2026-09-17 12:07:58.156802', '2026-09-17 10:47:46.058222');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (606, 'model_guard.max_file_size', '10', NULL, false, NULL, '2026-09-07 14:11:20.035922', '2026-07-31 16:53:49.52416');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (607, 'model_guard.max_triangles', '50000', NULL, false, NULL, '2026-09-07 14:11:20.040655', '2026-07-31 16:53:49.584292');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (608, 'model_guard.max_vertices', '30000', NULL, false, NULL, '2026-09-07 14:11:20.042586', '2026-07-31 16:53:49.586161');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (609, 'model_guard.max_mesh_count', '20', NULL, false, NULL, '2026-09-07 14:11:20.044405', '2026-07-31 16:53:49.587822');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (20, 'world_name', '米多100的3002', '世界名称', false, NULL, '2026-11-12 10:50:35.241107', '2026-04-08 16:27:13.46635');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (4820, 'world_ai_steward_enabled', 'false', NULL, false, NULL, '2026-10-09 22:47:30.91381', '2026-10-09 20:03:01.909969');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (21, 'world_url', 'http://localhost:3002', '世界访问URL（对外域名）', false, NULL, '2026-11-12 10:50:35.242296', '2026-04-08 16:27:13.494513');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1638, 'chat_log_s3_prefix', 'chat-archive', 'S3 key 前缀（默认 chat-archive/YYYY/MM/DD.jsonl.gz）', false, NULL, '2026-09-18 06:57:25.212124', '2026-09-18 06:57:25.212124');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1633, 'chat_log_retention_days', '7', '本地保留天数（1~365），到期清除已成功归档的本地行', false, NULL, '2026-09-18 07:01:55.6678', '2026-09-18 06:57:25.209633');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1637, 'chat_log_s3_bucket', '', 'S3 bucket 名', false, NULL, '2026-09-18 07:01:58.366584', '2026-09-18 06:57:25.211742');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1634, 'chat_log_remote_enabled', 'false', '远端归档开关（默认关）', false, NULL, '2026-09-18 07:03:04.139985', '2026-09-18 06:57:25.21025');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1635, 'chat_log_remote_provider', 'none', '归档目的地（none|s3|baidu[预留]）', false, NULL, '2026-09-18 07:03:04.141106', '2026-09-18 06:57:25.210746');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1636, 'chat_log_s3_endpoint', '', 'S3 兼容 endpoint（覆盖 OSS/COS/MinIO）', false, NULL, '2026-09-18 07:01:58.366172', '2026-09-18 06:57:25.211295');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1462, 'max_agents', '50', '全局并发 Agent 上限', false, NULL, '2026-10-10 08:13:29.035716', '2026-09-17 21:45:50.893979');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1459, 'agent_push_default', 'eco', 'Agent 推送默认档（eco|standard|realtime）', false, NULL, '2026-10-10 08:15:45.100111', '2026-09-17 21:45:50.892425');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1461, 'agent_voice_relay', 'false', '语音是否中继给 Agent（默认关）', false, NULL, '2026-10-10 08:14:57.909711', '2026-09-17 21:45:50.893469');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1641, 'chat_log_upload_hour', '3', '每日归档时刻（0~23，默认凌晨 3 点）', false, NULL, '2026-09-18 06:57:25.213504', '2026-09-18 06:57:25.213504');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (5522, 'building_floor_height', '2.4', 'AI 建楼默认层高(米)：building recipe 每层的高度。墙件比它矮时自动沿高度堆叠（0.625m 的 building_block 叠 4 块 = 2.4m 一层）', false, NULL, '2026-10-12 17:48:18.795762', '2026-10-12 17:48:18.795762');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (5647, 'ambient_music', '{"enabled":false,"url":"/uploads/character-templates/sounds/env-city.mp3","mode":"loop","volume":0.55,"fadeIn":3}', '场景背景音乐（进世界播放）', false, NULL, '2026-11-03 19:14:07.662419', '2026-11-03 16:49:47.533368');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (856, 'world_ground_config', '{"width":2000,"depth":2000,"gridSize":100,"color":"#2d5016"}', '世界主地块大小配置', false, NULL, '2026-10-18 11:05:42.207269', '2026-08-24 17:37:52.821403');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (5598, 'audio_weather', '{"wind":{"enabled":true,"url":"/uploads/character-templates/sounds/weather-wind.mp3","candidates":["/uploads/character-templates/sounds/weather-wind.mp3"],"maxVolume":0.09,"freqFrom":100,"freqTo":250},"rain":{"enabled":true,"url":"/uploads/character-templates/sounds/weather-rain.mp3","candidates":["/uploads/character-templates/sounds/weather-rain.mp3","/uploads/character-templates/sounds/weather-rain-b.mp3"],"maxVolume":0.7},"snow":{"enabled":true,"url":"/uploads/character-templates/sounds/weather-snow-light.mp3","candidates":["/uploads/character-templates/sounds/weather-snow-light.mp3"],"maxVolume":0.25},"fog":{"enabled":true,"url":"/uploads/character-templates/sounds/weather-fog-desert.mp3","candidates":["/uploads/character-templates/sounds/weather-fog-desert.mp3"],"maxVolume":0.2,"lowpassFrom":20000,"lowpassTo":1800},"thunder":{"enabled":true,"url":"/uploads/character-templates/sounds/weather-thunder.mp3","candidates":["/uploads/character-templates/sounds/weather-thunder.mp3"],"minGap":15,"maxGap":40,"volume":0.45}}', '天气联动音频配置（风/雨/雪/雾/雷）', false, NULL, '2026-11-15 08:52:02.23991', '2026-11-03 12:31:04.975971');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (1632, 'chat_log_enabled', 'true', '聊天记录总开关（关后停止写入 world_chat_log）', false, NULL, '2026-09-18 07:09:16.611881', '2026-09-18 06:57:25.186775');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (2585, 'agent_max_speed', '12', 'Agent 移动速度上限 m/s（1~20，默认 9 与真人一致）', false, NULL, '2026-09-20 10:39:32.596533', '2026-09-19 07:09:21.106244');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (3899, 'agent_follow_speed', '8', 'Agent 跟随速度上限 m/s（1~20，默认 8；仅 follow 使用）', false, NULL, '2026-09-20 14:32:20.050306', '2026-09-20 14:31:47.62095');

-- 第三方素材服务密钥由站长单独配置，发行版不预置。

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (4557, 'threejs_issue_config', '{"thresholds":{"bigGeometry":1000,"bigDimension":50,"timers":1,"minObjectDim":0.5}}', 'Three.js 问题库词条配置（后台可视化维护）', false, NULL, '2026-09-24 16:40:19.585853', '2026-09-24 15:58:07.49825');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (2598, 'agent_observe_rate_key', '1', 'Key Agent observe 采样率（次/秒，1~10，默认 1）', false, NULL, '2026-10-10 08:14:57.908872', '2026-09-19 07:12:36.289122');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (2306, 'agent_max_connections_per_agent', '1', '单个 Agent 并发连接上限（1~10，超出时新连接顶掉旧连接）', false, NULL, '2026-10-10 08:14:57.909297', '2026-09-18 19:09:30.945751');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (5605, 'ambient_pads', '[{"id":"pad_wind","name":"env-wind.mp3","url":"/uploads/character-templates/sounds/env-wind.mp3","x":0,"y":0,"z":0,"radius":120,"volume":0.35,"loop":false,"fadeIn":3,"enabled":true},{"id":"pad_birds","name":"env-birds.mp3","url":"/uploads/character-templates/sounds/env-birds.mp3","x":900,"y":8.5,"z":700,"radius":40,"volume":0.6,"loop":false,"fadeIn":2,"enabled":true}]', '环境声点位（声音 + 坐标 + 可听半径 + 音量）', false, NULL, '2026-11-05 16:59:32.188731', '2026-11-03 13:37:57.334215');

INSERT INTO public.system_config (id, config_key, config_value, description, is_sensitive, updated_by, updated_at, created_at) VALUES (4975, 'world_ai_gen3d_enabled', 'false', NULL, false, NULL, '2026-10-10 18:15:11.661435', '2026-10-10 07:38:25.175317');

INSERT INTO public.ui_controls (id, control_id, control_name, control_type, category, position_x, position_y, width, height, position_type, mobile_position_x, mobile_position_y, mobile_width, mobile_height, style_config, is_visible, is_enabled, z_index, related_module, description, created_at, updated_at, created_by, updated_by, h_align, v_align, landscape_position_x, landscape_position_y, landscape_width, landscape_height) VALUES (1719, 'mobile_turn_right_btn', '右转按钮', 'button', 'mobile', 'auto', '180px', '50px', '50px', 'fixed', '6%', '13%', '50px', '50px', '{}', true, true, 1000, 'mobileControls.js', '按住向右转向（等效桌面端E键）', '2026-07-22 15:45:39.776259', '2026-11-16 11:55:12.392488', NULL, 1, 'right', 'bottom', '0%', '18%', '50px', '50px');

INSERT INTO public.ui_controls (id, control_id, control_name, control_type, category, position_x, position_y, width, height, position_type, mobile_position_x, mobile_position_y, mobile_width, mobile_height, style_config, is_visible, is_enabled, z_index, related_module, description, created_at, updated_at, created_by, updated_by, h_align, v_align, landscape_position_x, landscape_position_y, landscape_width, landscape_height) VALUES (16, 'btn_profile', '个人资料', 'button', 'general', '0px', '20px', '48px', '48px', 'fixed', '0px', '20px', '48px', '48px', '{}', true, true, 1000, 'ui.js', '右上角个人资料按钮', '2026-03-08 08:45:38.853341', '2026-11-16 11:55:12.380339', NULL, 1, 'left', 'top', '0px', '20px', '48px', '48px');

INSERT INTO public.ui_controls (id, control_id, control_name, control_type, category, position_x, position_y, width, height, position_type, mobile_position_x, mobile_position_y, mobile_width, mobile_height, style_config, is_visible, is_enabled, z_index, related_module, description, created_at, updated_at, created_by, updated_by, h_align, v_align, landscape_position_x, landscape_position_y, landscape_width, landscape_height) VALUES (39, 'debug_panel', '坐标调试面板', 'panel', 'general', '42%', '2%', '277.732px', '30px', 'fixed', '0%', '0%', '274px', '33px', '{}', true, true, 1000, 'main.js', '显示当前坐标、FPS、相机模式等调试信息', '2026-06-02 14:49:05.160948', '2026-11-16 11:55:12.381381', NULL, 1, 'right', 'top', '23%', '0%', '275px', '30px');

INSERT INTO public.ui_controls (id, control_id, control_name, control_type, category, position_x, position_y, width, height, position_type, mobile_position_x, mobile_position_y, mobile_width, mobile_height, style_config, is_visible, is_enabled, z_index, related_module, description, created_at, updated_at, created_by, updated_by, h_align, v_align, landscape_position_x, landscape_position_y, landscape_width, landscape_height) VALUES (35, 'minimap', '小地图', 'minimap', 'general', '0%', '0%', '112px', '74px', 'fixed', '0%', '1%', '136px', '76px', '{}', false, true, 1000, 'ui.js', '右上角小地图', '2026-06-02 14:49:05.155127', '2026-11-16 11:55:12.382434', NULL, 1, 'right', 'top', '0%', '0%', '136px', '76px');

INSERT INTO public.ui_controls (id, control_id, control_name, control_type, category, position_x, position_y, width, height, position_type, mobile_position_x, mobile_position_y, mobile_width, mobile_height, style_config, is_visible, is_enabled, z_index, related_module, description, created_at, updated_at, created_by, updated_by, h_align, v_align, landscape_position_x, landscape_position_y, landscape_width, landscape_height) VALUES (95, 'performance_monitor', '性能监控面板', 'panel', 'general', '8%', '6%', '200px', '120px', 'fixed', 'auto', 'auto', '150px', '100px', '{}', false, true, 1000, 'performance-optimization.js', '显示FPS和性能指标', '2026-06-18 15:34:26.474001', '2026-11-16 11:55:12.383494', NULL, 1, 'right', 'bottom', 'auto', 'auto', '150px', '100px');

INSERT INTO public.ui_controls (id, control_id, control_name, control_type, category, position_x, position_y, width, height, position_type, mobile_position_x, mobile_position_y, mobile_width, mobile_height, style_config, is_visible, is_enabled, z_index, related_module, description, created_at, updated_at, created_by, updated_by, h_align, v_align, landscape_position_x, landscape_position_y, landscape_width, landscape_height) VALUES (1718, 'mobile_turn_left_btn', '左转按钮', 'button', 'mobile', 'auto', '180px', '50px', '50px', 'fixed', '23%', '12%', '50px', '50px', '{}', true, true, 1000, 'mobileControls.js', '按住向左转向（等效桌面端Q键）', '2026-07-22 15:45:39.773824', '2026-11-16 11:55:12.393472', NULL, 1, 'right', 'bottom', '12%', '18%', '50px', '50px');

INSERT INTO public.ui_controls (id, control_id, control_name, control_type, category, position_x, position_y, width, height, position_type, mobile_position_x, mobile_position_y, mobile_width, mobile_height, style_config, is_visible, is_enabled, z_index, related_module, description, created_at, updated_at, created_by, updated_by, h_align, v_align, landscape_position_x, landscape_position_y, landscape_width, landscape_height) VALUES (5, 'skill_hud', '技能栏', 'panel', 'general', '35%', '94%', '283px', '30px', 'absolute', '42%', '82%', 'auto', '58px', '{}', false, true, 1000, 'skillHUD.js', '屏幕底部技能栏', '2026-03-08 08:11:01.849169', '2026-11-16 11:55:12.384603', NULL, 1, 'left', 'bottom', '42%', '82%', 'auto', '58px');

INSERT INTO public.ui_controls (id, control_id, control_name, control_type, category, position_x, position_y, width, height, position_type, mobile_position_x, mobile_position_y, mobile_width, mobile_height, style_config, is_visible, is_enabled, z_index, related_module, description, created_at, updated_at, created_by, updated_by, h_align, v_align, landscape_position_x, landscape_position_y, landscape_width, landscape_height) VALUES (17, 'btn_inventory', '物品管理', 'button', 'general', '60px', '20px', '48px', '48px', 'fixed', '60px', '20px', '48px', '48px', '{}', true, true, 1000, 'ui.js', '右上角物品管理按钮', '2026-03-08 08:45:38.853341', '2026-11-16 11:55:12.385642', NULL, 1, 'left', 'top', '60px', '20px', '48px', '48px');

INSERT INTO public.ui_controls (id, control_id, control_name, control_type, category, position_x, position_y, width, height, position_type, mobile_position_x, mobile_position_y, mobile_width, mobile_height, style_config, is_visible, is_enabled, z_index, related_module, description, created_at, updated_at, created_by, updated_by, h_align, v_align, landscape_position_x, landscape_position_y, landscape_width, landscape_height) VALUES (1, 'mobile_joystick', '移动摇杆', 'joystick', 'mobile', '24px', 'auto', '150px', '150px', 'fixed', '2%', '3%', '150px', '150px', '{}', true, true, 1000, 'mobileControls.js', '左下角虚拟摇杆，控制角色移动', '2026-03-08 08:11:01.849169', '2026-11-16 11:55:12.394483', NULL, 1, 'left', 'bottom', '2%', '3%', '150px', '150px');

INSERT INTO public.ui_controls (id, control_id, control_name, control_type, category, position_x, position_y, width, height, position_type, mobile_position_x, mobile_position_y, mobile_width, mobile_height, style_config, is_visible, is_enabled, z_index, related_module, description, created_at, updated_at, created_by, updated_by, h_align, v_align, landscape_position_x, landscape_position_y, landscape_width, landscape_height) VALUES (4, 'mobile_camera_toggle_btn', '视角切换按钮', 'button', 'mobile', 'auto', '24px', '60px', '60px', 'fixed', '2%', '25%', '45px', '46px', '{}', true, true, 1000, 'mobileControls.js', '第一/第三人称视角切换', '2026-03-08 08:11:01.849169', '2026-11-16 11:55:12.395775', NULL, 1, 'right', 'bottom', '22%', '0%', '44px', '44px');

INSERT INTO public.ui_controls (id, control_id, control_name, control_type, category, position_x, position_y, width, height, position_type, mobile_position_x, mobile_position_y, mobile_width, mobile_height, style_config, is_visible, is_enabled, z_index, related_module, description, created_at, updated_at, created_by, updated_by, h_align, v_align, landscape_position_x, landscape_position_y, landscape_width, landscape_height) VALUES (2, 'mobile_jump_btn', '跳跃按钮', 'button', 'mobile', 'auto', '24px', '70px', '70px', 'fixed', '22%', '0%', '57px', '59px', '{}', true, true, 1000, 'mobileControls.js', '右下角跳跃按钮', '2026-03-08 08:11:01.849169', '2026-11-16 11:55:12.396965', NULL, 1, 'right', 'bottom', '11%', '0%', '53px', '52px');

INSERT INTO public.ui_controls (id, control_id, control_name, control_type, category, position_x, position_y, width, height, position_type, mobile_position_x, mobile_position_y, mobile_width, mobile_height, style_config, is_visible, is_enabled, z_index, related_module, description, created_at, updated_at, created_by, updated_by, h_align, v_align, landscape_position_x, landscape_position_y, landscape_width, landscape_height) VALUES (19326, 'wi_fab', '玩法按钮', 'button', 'general', '1%', '15%', '126.159px', '30px', 'fixed', '0%', '15%', '88px', '30px', '{}', true, true, 880, 'worldInteractions.js', '打开玩法/任务面板', '2026-11-16 11:23:32.33745', '2026-11-16 14:58:44.917283', NULL, 1, 'left', 'top', '0%', '182px', '88px', '30px');

INSERT INTO public.ui_controls (id, control_id, control_name, control_type, category, position_x, position_y, width, height, position_type, mobile_position_x, mobile_position_y, mobile_width, mobile_height, style_config, is_visible, is_enabled, z_index, related_module, description, created_at, updated_at, created_by, updated_by, h_align, v_align, landscape_position_x, landscape_position_y, landscape_width, landscape_height) VALUES (17715, 'federation_portal_btn', '联邦传送门按钮', 'button', 'general', '0%', '11%', '141.008px', '50.0586px', 'fixed', '0%', '6%', '114.399px', '39.9245px', '{}', true, true, 1000, 'federationUI.js', '打开联邦世界传送界面', '2026-11-03 19:58:33.642708', '2026-11-16 11:55:12.387561', NULL, 1, 'right', 'top', '1%', '2%', 'auto', 'auto');

INSERT INTO public.ui_controls (id, control_id, control_name, control_type, category, position_x, position_y, width, height, position_type, mobile_position_x, mobile_position_y, mobile_width, mobile_height, style_config, is_visible, is_enabled, z_index, related_module, description, created_at, updated_at, created_by, updated_by, h_align, v_align, landscape_position_x, landscape_position_y, landscape_width, landscape_height) VALUES (7, 'health_bar', '血条', 'healthbar', 'general', '13%', '1%', '50px', '31px', 'fixed', '29%', '12%', '70px', '30px', '{}', false, true, 1000, 'ui.js', '左上角生命值显示', '2026-03-08 08:11:01.849169', '2026-11-16 11:55:12.388484', NULL, 1, 'left', 'top', '19%', '2%', '70px', '30px');

INSERT INTO public.ui_controls (id, control_id, control_name, control_type, category, position_x, position_y, width, height, position_type, mobile_position_x, mobile_position_y, mobile_width, mobile_height, style_config, is_visible, is_enabled, z_index, related_module, description, created_at, updated_at, created_by, updated_by, h_align, v_align, landscape_position_x, landscape_position_y, landscape_width, landscape_height) VALUES (92, 'portal_btn', '世界传送门按钮', 'button', 'general', '0%', '4%', '142.833px', '54.0167px', 'fixed', '0%', '13%', '173.119px', '45.9569px', '{}', true, true, 1000, 'portalManager.js', '打开传送门界面', '2026-06-18 15:34:26.47102', '2026-11-16 11:55:12.37875', NULL, 1, 'right', 'top', '0%', '14%', '156px', '35px');

INSERT INTO public.ui_controls (id, control_id, control_name, control_type, category, position_x, position_y, width, height, position_type, mobile_position_x, mobile_position_y, mobile_width, mobile_height, style_config, is_visible, is_enabled, z_index, related_module, description, created_at, updated_at, created_by, updated_by, h_align, v_align, landscape_position_x, landscape_position_y, landscape_width, landscape_height) VALUES (19325, 'btn_language', '语言切换按钮', 'button', 'general', '120px', '20px', '48px', '48px', 'fixed', '120px', '20px', '48px', '48px', '{}', true, true, 1000, 'main.js', '切换中英文界面', '2026-11-16 10:51:32.926797', '2026-11-16 11:55:12.389359', NULL, 1, 'left', 'top', '120px', '20px', '48px', '48px');

INSERT INTO public.ui_controls (id, control_id, control_name, control_type, category, position_x, position_y, width, height, position_type, mobile_position_x, mobile_position_y, mobile_width, mobile_height, style_config, is_visible, is_enabled, z_index, related_module, description, created_at, updated_at, created_by, updated_by, h_align, v_align, landscape_position_x, landscape_position_y, landscape_width, landscape_height) VALUES (6, 'skill_voice_btn', '语音按钮', 'button', 'general', '3%', '7%', '54px', '48px', 'fixed', '0%', '35%', '58px', '58px', '{}', true, true, 1000, 'skillHUD.js', '语音输入按钮', '2026-03-08 08:11:01.849169', '2026-11-16 11:55:12.390389', NULL, 1, 'left', 'bottom', '0%', '35%', '58px', '58px');

INSERT INTO public.ui_controls (id, control_id, control_name, control_type, category, position_x, position_y, width, height, position_type, mobile_position_x, mobile_position_y, mobile_width, mobile_height, style_config, is_visible, is_enabled, z_index, related_module, description, created_at, updated_at, created_by, updated_by, h_align, v_align, landscape_position_x, landscape_position_y, landscape_width, landscape_height) VALUES (3, 'mobile_sprint_btn', '冲刺按钮', 'button', 'mobile', 'auto', '24px', '60px', '60px', 'fixed', '5%', '0%', '57px', '57px', '{}', true, true, 1000, 'mobileControls.js', '冲刺/加速按钮', '2026-03-08 08:11:01.849169', '2026-11-16 11:55:12.391408', NULL, 1, 'right', 'bottom', '0%', '0%', '55px', '55px');

INSERT INTO public.world_rules (id, pvp_enabled, pve_enabled, allow_foreign_attack, damage_multiplier, allow_skill_types, max_foreign_level, respawn_enabled, friendly_fire, world_type, created_at, updated_at) VALUES ('4fe1c6f3-e692-4b75-a56b-3a021eb06033', false, true, false, 1, '{perform,build}', 999, true, false, 'normal', '2026-02-25 17:03:19.561528', '2026-10-09 22:50:19.910734');;

-- ================= 部署端修正 =================
UPDATE public.system_config SET config_value = gen_random_uuid()::text, updated_at = NOW()
 WHERE config_key = 'world_id' AND config_value = '550e8400-e29b-41d4-a716-446655440000';

UPDATE public.system_config SET config_value = to_char(CURRENT_DATE,'YYYY-MM-DD'), updated_at = NOW()
 WHERE config_key = 'first_deploy_date';

DELETE FROM public.world_config WHERE key = 'federation_config';


-- ===== 3) 角色模板：内置棍人 + 2 个自带文件的模板 =====
INSERT INTO public.character_templates (id, name, description, glb_url, glb_hash, thumbnail_url, access_level, character_role, is_active, is_default, sort_order, created_at, updated_at, created_by_admin_id, created_by_name, anim_walk_url, anim_run_url, anim_jump_url, anim_attack1_url, anim_hit_url, anim_death_url, anim_attack2_url, anim_attack3_url, anim_idle_url, anim_turn_left_url, anim_turn_right_url, anim_attack_stab_url, anim_attack_slash_url, anim_attack_swing_url, anim_attack_uppercut_url, anim_sheath_url, anim_draw_sword_url, anim_set, weapon_id, weapon_config, bone_map, anim_sounds, weapon_sounds, is_federated, source_world_id, source_template_id, resource_urls, anim_adapt, last_sync_time, fit_config, calibration_config, weapon_socket_config, bone_mapping_config, is_calibrated, calibrated_at, calibration_version, model_source_platform, selected_anim_platform, anim_mode) VALUES ('14b7f405-8343-4c3d-8890-7df209b7b20a', '几何体棍人', '内置默认方块人角色模板', NULL, NULL, NULL, 'public', 'player', true, false, 0, '2026-02-26 11:41:30.391468', '2026-11-03 20:40:00.872569', 1, 'admin', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{}', NULL, '{}', '{}', '{}', '{}', false, NULL, NULL, '{}', '{}', NULL, '{}', '{}', '{}', '{}', false, NULL, 1, 'auto', '', 'custom');

INSERT INTO public.character_templates (id, name, description, glb_url, glb_hash, thumbnail_url, access_level, character_role, is_active, is_default, sort_order, created_at, updated_at, created_by_admin_id, created_by_name, anim_walk_url, anim_run_url, anim_jump_url, anim_attack1_url, anim_hit_url, anim_death_url, anim_attack2_url, anim_attack3_url, anim_idle_url, anim_turn_left_url, anim_turn_right_url, anim_attack_stab_url, anim_attack_slash_url, anim_attack_swing_url, anim_attack_uppercut_url, anim_sheath_url, anim_draw_sword_url, anim_set, weapon_id, weapon_config, bone_map, anim_sounds, weapon_sounds, is_federated, source_world_id, source_template_id, resource_urls, anim_adapt, last_sync_time, fit_config, calibration_config, weapon_socket_config, bone_mapping_config, is_calibrated, calibrated_at, calibration_version, model_source_platform, selected_anim_platform, anim_mode) VALUES ('3e7089c4-0b2e-46e3-b51e-6bcffdb186e1', '新生成美女无皮', '', '/uploads/character-templates/char-1780308958337-973251791.glb', '240fc219c2849824a505e9d0b5bba2ee3febc8c7d195cb6862bb763761971269', NULL, 'public', 'player', true, false, 0, '2026-06-01 18:15:58.517934', '2026-06-05 17:09:49.96662', NULL, NULL, '/uploads/anim-library/anim-1779416734316-192850102.glb', '/uploads/anim-library/anim-1779359981454-823651996.glb', '/uploads/anim-library/anim-1779415657416-64578244.glb', NULL, NULL, NULL, NULL, NULL, '/uploads/anim-library/anim-1780048384423-799659208.glb', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{}', NULL, '{}', '{"root": "mixamorigRightToeBase", "camera": "mixamorigHead", "rightHand": "mixamorigRightHandThumb3"}', '{}', '{}', false, NULL, NULL, '{}', '{}', NULL, '{}', '{"centerPoint": {"x": -0.04590518321274256, "y": 0.8999984678187027, "z": -0.021532169358142242}, "groundHeight": 0, "isCalibrated": true, "footContactPoints": []}', '{"rightHand": {"boneName": "mixamorigRightHandThumb3", "position": {"x": 0, "y": 0, "z": 0}, "rotation": {"x": 5, "y": -18, "z": 56}, "confirmed": true, "weaponType": "lightsaber"}}', '{}', true, '2026-06-05 17:08:03.566', 1, 'auto', 'mixamo', 'platform');

INSERT INTO public.character_templates (id, name, description, glb_url, glb_hash, thumbnail_url, access_level, character_role, is_active, is_default, sort_order, created_at, updated_at, created_by_admin_id, created_by_name, anim_walk_url, anim_run_url, anim_jump_url, anim_attack1_url, anim_hit_url, anim_death_url, anim_attack2_url, anim_attack3_url, anim_idle_url, anim_turn_left_url, anim_turn_right_url, anim_attack_stab_url, anim_attack_slash_url, anim_attack_swing_url, anim_attack_uppercut_url, anim_sheath_url, anim_draw_sword_url, anim_set, weapon_id, weapon_config, bone_map, anim_sounds, weapon_sounds, is_federated, source_world_id, source_template_id, resource_urls, anim_adapt, last_sync_time, fit_config, calibration_config, weapon_socket_config, bone_mapping_config, is_calibrated, calibrated_at, calibration_version, model_source_platform, selected_anim_platform, anim_mode) VALUES ('fe29ed57-d8e0-4d9d-aaaf-21c1580ad05d', '线上转换的GLB', '', '/uploads/character-templates/char-1772847423638-210646326.glb', '43a4067dc12fdaefa1b2d7dcf965daa354c85b3b884b7af21a38160f0d44cf0e', NULL, 'public', 'player', true, false, 0, '2026-03-07 09:37:03.641235', '2026-11-14 19:58:12.516478', 1, 'admin', '/uploads/character-templates/char-1774260405787-934220533.glb', '/uploads/character-templates/char-1774312314965-745337669.glb', '/uploads/character-templates/char-1772848040796-913064136.glb', '/uploads/character-templates/char-1774312328044-927828072.glb', '/uploads/character-templates/char-1772848040799-927322448.glb', '/uploads/character-templates/char-1774312587122-55241138.glb', '/uploads/character-templates/char-1772848040803-864301574.glb', '/uploads/character-templates/char-1772848040803-314671954.glb', '/uploads/character-templates/char-1772848040795-98054925.glb', '/uploads/character-templates/char-1774337750574-469704013.glb', '/uploads/character-templates/char-1774337750575-437692745.glb', '/uploads/character-templates/char-1774312498749-614683128.glb', '/uploads/character-templates/char-1774312498750-297291784.glb', '/uploads/character-templates/char-1774312498750-971457143.glb', '/uploads/character-templates/char-1774312498751-717846157.glb', '/uploads/character-templates/char-1772848040802-98513754.glb', '/uploads/character-templates/char-1772848040801-863156404.glb', '{}', NULL, '{}', '{"root": "mixamorigLeftToeBase", "camera": "mixamorigHeadTop_End", "rightHand": "mixamorigRightHandIndex4"}', '{"hit": "/uploads/character-templates/sounds/hit.mp3", "run": "/uploads/character-templates/sounds/run.mp3", "idle": "/uploads/character-templates/sounds/sound-1778469413508-827206774.mp3", "jump": "/uploads/character-templates/sounds/jump.mp3", "land": "/uploads/character-templates/sounds/land.mp3", "walk": "/uploads/character-templates/sounds/walk.mp3", "death": "/uploads/character-templates/sounds/death.mp3", "sheath": "/uploads/character-templates/sounds/sheath.mp3", "attack1": "/uploads/character-templates/sounds/attack1.mp3", "attack2": "/uploads/character-templates/sounds/attack2.mp3", "attack3": "/uploads/character-templates/sounds/attack3.mp3", "draw_sword": "/uploads/character-templates/sounds/draw_sword.mp3", "attack_stab": "/uploads/character-templates/sounds/attack_stab.mp3", "attack_slash": "/uploads/character-templates/sounds/attack_slash.mp3", "attack_swing": "/uploads/character-templates/sounds/attack_swing.mp3"}', '{"draw": "/uploads/character-templates/sounds/weapon_draw.mp3", "swing": "/uploads/character-templates/sounds/weapon_swing.mp3", "sheath": "/uploads/character-templates/sounds/weapon_sheath.mp3", "hit_impact": "/uploads/character-templates/sounds/weapon_hit_impact.mp3"}', false, NULL, NULL, '{}', '{}', NULL, '{}', '{"centerPoint": {"x": -0.0037289997235732675, "y": -0.0019775140278220776, "z": 0.0013134407079507526}, "groundHeight": 0.0123146422430119, "isCalibrated": true, "footContactPoints": [{"x": 0.07910201837323078, "y": 0.0123146422430119, "z": -0.04741097506597146, "boneName": "mixamorigLeftFoot"}, {"x": -0.0871950389263313, "y": 0.026068782837541694, "z": -0.047410975132010744, "boneName": "mixamorigRightFoot"}]}', '{"rightHand": {"boneName": "mixamorigRightHandIndex4", "position": {"x": -0.010572414574446576, "y": 0.0012401187014590143, "z": 0.004324218066826327}, "rotation": {"x": -28, "y": 30, "z": 0}, "confirmed": true, "weaponType": "lightsaber"}}', '{}', true, '2026-03-25 18:08:52.502', 1, NULL, NULL, 'custom');;

-- ============================================================
-- 动作库种子数据（角色动作：待机/走路/奔跑/跳跃/转向/攻击）
-- 说明：动作不在角色模型内，而是由本表提供、运行时重定向到角色骨骼。
--       本表为空 => 角色只会 T-pose，不会有任何动作。
-- 幂等：靠主键 ON CONFLICT DO NOTHING，重复执行安全。
-- 动作文件位置：public/uploads/anim-library/
-- ============================================================

INSERT INTO public.animation_library
  (id, name, anim_key, glb_url, glb_hash, label, description, is_active, sort_order, created_by_admin_id, created_by_name, created_at, updated_at, platform, platform_name, sound_url, sound_name)
VALUES
  ('da38dc15-9fd6-45cb-b680-36afe6e9e58a', '⚔️ 挥砍', 'attack_slash', '/uploads/anim-library/anim-1788168032972-885973649.glb', '8e77917fcf97ac46393e3cb2bb562f2eeac08cf939ae189b95ce9178b6ecee91', '⚔️ 挥砍', NULL, TRUE, 0, NULL, NULL, '2026-08-31 09:20:32.979', '2026-08-31 09:20:32.979', 'mixamo', 'Mixamo', NULL, NULL),
  ('23340edf-ae8f-4670-b52b-7eba4ab2b07a', '⚔️ 挥砍', 'attack_slash', '/uploads/anim-library/anim-1788167785209-773140698.glb', '42c5c876a4aef96b8729e6737971ec35ab9f0799f8cf5c748e667b842b5ee5b7', '⚔️ 挥砍', NULL, FALSE, 0, NULL, NULL, '2026-08-31 09:16:25.238', '2026-08-31 09:16:25.238', 'mixamo', 'Mixamo', NULL, NULL),
  ('8490b858-cdf8-45e3-85ca-5f86446fe294', '🗡️ 刺击', 'attack_stab', '/uploads/anim-library/anim-1788169110614-246124029.glb', '46593059d6fad97b6f73160ddfccf4de9e9fb62e08e5e83202bdb36c195605cb', '🗡️ 刺击', NULL, TRUE, 0, NULL, NULL, '2026-08-31 09:38:30.623', '2026-08-31 09:38:30.623', 'mixamo', 'Mixamo', NULL, NULL),
  ('bf560d02-abd2-4724-ab68-e7a7bb833c43', '🗡️ 刺击', 'attack_stab', '/uploads/anim-library/anim-1788167798666-521945808.glb', 'a659d257ce7bc398da2d83e7168fdf21f9a8338f538b17203c06e37d402494b0', '🗡️ 刺击', NULL, FALSE, 0, NULL, NULL, '2026-08-31 09:16:38.674', '2026-08-31 09:16:38.674', 'mixamo', 'Mixamo', NULL, NULL),
  ('4677f959-6077-41da-9b39-a6ce2f0c36d8', '🧍 待机', 'idle', '/uploads/anim-library/anim-1779353424049-284795928.glb', '4c2ffcdad54a40e5f0f9a6eeb31e7c0b96088c18414f22e3bf3b3cc1c3de4eff', '🧍 待机', NULL, FALSE, 0, NULL, NULL, '2026-05-21 08:50:24.119', '2026-05-21 08:50:24.119', 'mixamo', 'Mixamo', NULL, NULL),
  ('07e09a7a-2d4d-426a-b31c-d1a352ebe994', '待机', 'idle', '/uploads/anim-library/anim-1779266358942-3366866.fbx', 'db77eab2265c49bb97b127da51bd978ded1316986276c377d07b0beb4139046b', '🧍 待机', NULL, FALSE, 0, NULL, NULL, '2026-05-20 08:39:18.950', '2026-05-20 08:39:18.950', 'mixamo', NULL, NULL, NULL),
  ('6522a525-2738-4e41-88df-330de0e9cd0c', '🧍 待机', 'idle', '/uploads/anim-library/anim-1779410080245-425427073.glb', '2370407dbc30c49efab735e6e9f8d7393f06d06f5dfee27758635722e899e0a9', '🧍 待机', NULL, FALSE, 0, NULL, NULL, '2026-05-22 00:34:40.317', '2026-05-22 00:34:40.317', 'mixamo', 'Mixamo', NULL, NULL),
  ('896f6ca4-e0f2-4f3a-847e-548f0fc246c3', '🧍 待机', 'idle', '/uploads/anim-library/anim-1779417216335-269714658.glb', '9cfbd1b630931ae0354a7d1055cc76b685cf7467db57694086c2b632b16eb239', '🧍 待机', NULL, FALSE, 0, NULL, NULL, '2026-05-22 02:33:36.348', '2026-05-22 02:33:36.348', 'mixamo', 'Mixamo', NULL, NULL),
  ('cffc0c48-4cce-4f9a-a1ac-9a4e20eebba6', '🧍 待机', 'idle', '/uploads/anim-library/anim-1780048384423-799659208.glb', 'bf15cf64dfd1052530e716b2beaacc5a506916f9a11b73a468d099e4c128aacc', '🧍 待机', NULL, TRUE, 0, NULL, NULL, '2026-05-29 09:53:04.451', '2026-05-29 09:53:04.451', 'mixamo', 'Mixamo', NULL, NULL),
  ('77f3b78d-f230-42ef-863f-0f42d18cf39f', '🦘 跳跃', 'jump', '/uploads/anim-library/anim-1779415657416-64578244.glb', 'f9e4884247251bd9e6418fa78838b8a4554c92b3881b614837bffc831311f37b', '🦘 跳跃', NULL, TRUE, 0, NULL, NULL, '2026-05-22 02:07:37.427', '2026-05-22 02:07:37.427', 'mixamo', 'Mixamo', NULL, NULL),
  ('f4bf646d-852f-476a-80e2-9931229a1aad', '🦘 跳跃', 'jump', '/uploads/anim-library/anim-1779410637651-700800011.glb', 'e518593bfcd2f99b73c514deecaf2b33f1a934e16904daf2539b3afe00949ed9', '🦘 跳跃', NULL, FALSE, 0, NULL, NULL, '2026-05-22 00:43:58.091', '2026-05-22 00:43:58.091', 'mixamo', 'Mixamo', NULL, NULL),
  ('7762fd31-ba90-4643-bed5-1ad85b85591b', '🏃 奔跑', 'run', '/uploads/anim-library/anim-1779263475939-548011705.fbx', '4bbe421419c2f3b121fa98562baada31d24b92d3ff0ae94deb5e14a3ce7bd0c3', '🏃 奔跑', NULL, FALSE, 0, NULL, NULL, '2026-05-20 07:51:16.403', '2026-05-20 07:51:16.403', 'mixamo', NULL, NULL, NULL),
  ('71b6d514-f39c-49b2-893d-760fc32f44a6', '🏃 奔跑', 'run', '/uploads/anim-library/anim-1779359981454-823651996.glb', '5c984e09b87f931b45dbc897fc5e3480f47ea414798158d30acfce05ad11146a', '🏃 奔跑', NULL, TRUE, 0, NULL, NULL, '2026-05-21 10:39:41.532', '2026-05-21 10:39:41.532', 'mixamo', 'Mixamo', NULL, NULL),
  ('3b619417-202b-4bb4-bef4-db319f2702d4', '↪️ 左转', 'turn_left', '/uploads/anim-library/anim-1779272114900-270542364.fbx', '7f4de6259429e8cab1189e4f67d707c53b16903f561a32fcd41e84971693e2b4', '↪️ 左转', NULL, FALSE, 0, NULL, NULL, '2026-05-20 10:15:14.915', '2026-05-20 10:15:14.915', 'mixamo', 'Mixamo', NULL, NULL),
  ('540e957a-5f2b-4e13-99df-535b39f56a77', '↪️ 左转', 'turn_left', '/uploads/anim-library/anim-1788168714856-574180717.glb', 'baac6cb8bad10e62629c147bc58738e218aa346dc887204301d85acb4b070903', '↪️ 左转', NULL, TRUE, 0, NULL, NULL, '2026-08-31 09:31:54.868', '2026-08-31 09:31:54.868', 'mixamo', 'Mixamo', NULL, NULL),
  ('efab2417-dc80-4231-8251-b6dfcc52cc5b', '↪️ 左转', 'turn_left', '/uploads/anim-library/anim-1779271254599-672965757.fbx', '7f4de6259429e8cab1189e4f67d707c53b16903f561a32fcd41e84971693e2b4', '↪️ 左转', NULL, FALSE, 0, NULL, NULL, '2026-05-20 10:00:54.614', '2026-05-20 10:00:54.614', 'mixamo', NULL, NULL, NULL),
  ('7ca31039-d43d-403b-9c21-e02a33c2af2c', '↪️ 左转', 'turn_left', '/uploads/anim-library/anim-1779271272539-116470477.fbx', '7f4de6259429e8cab1189e4f67d707c53b16903f561a32fcd41e84971693e2b4', '↪️ 左转', NULL, FALSE, 0, NULL, NULL, '2026-05-20 10:01:12.545', '2026-05-20 10:01:12.545', 'mixamo', NULL, NULL, NULL),
  ('b3970acb-10f5-46ff-9a7c-8f9164c79791', '↩️ 右转', 'turn_right', '/uploads/anim-library/anim-1788168727165-321057812.glb', '4fcc50ff7d206c5194f3954e92c91dc85b0818d857c982d0099e97282b1c7ecb', '↩️ 右转', NULL, TRUE, 0, NULL, NULL, '2026-08-31 09:32:07.172', '2026-08-31 09:32:07.172', 'mixamo', 'Mixamo', NULL, NULL),
  ('838e8fe3-aac5-4a3f-b0d6-d4ee8b5461fd', '🚶 走路', 'walk', '/uploads/anim-library/anim-1779416734316-192850102.glb', '6219160ba47c9cd19845e72457bb8292b133025a95b8e78e9917e3b5721bf365', '🚶 走路', NULL, TRUE, 0, NULL, NULL, '2026-05-22 02:25:34.324', '2026-05-22 02:25:34.324', 'mixamo', 'Mixamo', NULL, NULL)
ON CONFLICT (id) DO NOTHING;

-- ============================================================
-- AI 作品接入（2026-12-21 并入模板，新装库一次到位）
--   场景注册表 / 存档 / 排行榜 / 共享数据（4 表）
--   场景管理台：体检留痕 / 进出流水 / 日聚合指标（3 表）
--   场景奖励：规则 / 待领取记录（2 表）
--   附带：scene_apps 的 manifest/health/status 列、portals.target_scene_slug 列
-- 幂等写法（IF NOT EXISTS），与 database/migrations/ 下同名迁移保持一致。
-- ============================================================

CREATE TABLE IF NOT EXISTS public.scene_apps (
  app_id     text PRIMARY KEY,
  slug       text UNIQUE NOT NULL,
  name       text NOT NULL,
  auth_mode  text NOT NULL DEFAULT 'guestAllowed'
             CHECK (auth_mode IN ('required', 'guestAllowed', 'none')),
  enabled    boolean NOT NULL DEFAULT true,
  entry      text NOT NULL DEFAULT 'index.html',
  meta       jsonb NOT NULL DEFAULT '{}',
  manifest   jsonb,
  health     jsonb,
  status     text NOT NULL DEFAULT 'draft'
             CHECK (status IN ('draft', 'published', 'offline')),
  created_at timestamptz NOT NULL DEFAULT NOW(),
  updated_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.scene_saves (
  app_id     text NOT NULL,
  user_id    text NOT NULL,
  slot       text NOT NULL,
  data       jsonb NOT NULL,
  bytes      integer NOT NULL DEFAULT 0,
  version    integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY (app_id, user_id, slot)
);

CREATE TABLE IF NOT EXISTS public.scene_scores (
  id         bigserial PRIMARY KEY,
  app_id     text NOT NULL,
  board      text NOT NULL DEFAULT 'default',
  user_id    text NOT NULL,
  name       text,
  score      double precision NOT NULL,
  meta       jsonb NOT NULL DEFAULT '{}',
  period_day date NOT NULL DEFAULT CURRENT_DATE,
  created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_scene_scores_top
  ON public.scene_scores (app_id, board, period_day, score DESC);

CREATE TABLE IF NOT EXISTS public.scene_shared (
  app_id     text NOT NULL,
  key        text NOT NULL,
  value      jsonb NOT NULL,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY (app_id, key)
);

ALTER TABLE public.scene_apps ADD COLUMN IF NOT EXISTS manifest jsonb;
ALTER TABLE public.scene_apps ADD COLUMN IF NOT EXISTS health jsonb;
ALTER TABLE public.scene_apps ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'draft'
  CHECK (status IN ('draft', 'published', 'offline'));
ALTER TABLE public.portals ADD COLUMN IF NOT EXISTS target_scene_slug text;

CREATE TABLE IF NOT EXISTS public.scene_health_reports (
  id         bigserial PRIMARY KEY,
  slug       text NOT NULL,
  hard_pass  boolean NOT NULL,
  checks     jsonb NOT NULL DEFAULT '[]',
  metrics    jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_scene_health_slug ON public.scene_health_reports (slug, created_at DESC);

CREATE TABLE IF NOT EXISTS public.scene_arrivals (
  id                bigserial PRIMARY KEY,
  slug              text NOT NULL,
  user_id           text,
  portal_id         uuid,
  entered_at        timestamptz NOT NULL DEFAULT NOW(),
  left_at           timestamptz,
  returned_to_world boolean NOT NULL DEFAULT false,
  peak_players      int NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_scene_arrivals_slug ON public.scene_arrivals (slug, entered_at DESC);

CREATE TABLE IF NOT EXISTS public.scene_metrics_daily (
  slug                 text NOT NULL,
  day                  date NOT NULL,
  entries              int NOT NULL DEFAULT 0,
  returns              int NOT NULL DEFAULT 0,
  multiplayer_sessions int NOT NULL DEFAULT 0,
  unique_users         int NOT NULL DEFAULT 0,
  PRIMARY KEY (slug, day)
);

CREATE TABLE IF NOT EXISTS public.scene_reward_rules (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id      TEXT NOT NULL REFERENCES public.scene_apps(app_id) ON DELETE CASCADE,
  rule_key    TEXT NOT NULL,
  title       TEXT NOT NULL,
  desc_text   TEXT,
  pool_id     UUID NOT NULL REFERENCES public.reward_pools(id) ON DELETE CASCADE,
  max_claims  INTEGER NOT NULL DEFAULT 1 CHECK (max_claims >= 1 AND max_claims <= 100),
  ttl_hours   INTEGER NOT NULL DEFAULT 24 CHECK (ttl_hours >= 1 AND ttl_hours <= 8760),
  enabled     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_scene_reward_rules_key UNIQUE (app_id, rule_key),
  CONSTRAINT chk_scene_reward_rules_key CHECK (rule_key ~ '^[a-z0-9][a-z0-9_-]{0,47}$')
);

CREATE TABLE IF NOT EXISTS public.scene_reward_claims (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id        TEXT NOT NULL REFERENCES public.scene_apps(app_id) ON DELETE CASCADE,
  rule_id       UUID NOT NULL REFERENCES public.scene_reward_rules(id) ON DELETE CASCADE,
  rule_key      TEXT NOT NULL,
  user_id       UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  claim_no      INTEGER NOT NULL DEFAULT 1,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','claimed','expired','dismissed')),
  code_id       UUID REFERENCES public.reward_codes(id) ON DELETE SET NULL,
  inventory_id  UUID,
  expires_at    TIMESTAMPTZ NOT NULL,
  claimed_at    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_scene_reward_claims UNIQUE (app_id, user_id, rule_key, claim_no)
);
CREATE INDEX IF NOT EXISTS idx_scene_reward_claims_pending ON public.scene_reward_claims (app_id, user_id, status);
CREATE INDEX IF NOT EXISTS idx_scene_reward_claims_rule ON public.scene_reward_claims (rule_id, user_id);

COMMENT ON TABLE public.scene_apps  IS 'AI 作品接入：已登记的场景/作品（slug 唯一，enabled 控制可用）';
COMMENT ON TABLE public.scene_saves IS 'AI 作品接入：云存档（按 app_id + user_id + slot 隔离）';
COMMENT ON TABLE public.scene_scores IS 'AI 作品接入：排行榜提交记录（period_day 供日榜聚合）';
COMMENT ON TABLE public.scene_shared IS 'AI 作品接入：世界级共享数据（留言板/共享物件/幽灵）';
COMMENT ON TABLE public.scene_reward_rules  IS 'AI 作品接入：场景奖励规则（ruleKey → 奖池 / 每人次数 / 待领取有效期；作品只能传 ruleKey）';
COMMENT ON TABLE public.scene_reward_claims IS 'AI 作品接入：场景奖励待领取/已领取记录（pending 不锁码，claim 时才认领 reward_codes 写 player_inventory）';

-- BEGIN GENERATED INSTALL MIGRATIONS
SET search_path = public;

-- database/migrations/add_federation_travel.sql
-- 双协议入口与跨世界登录。已有世界保留原始地址，下一轮状态检查填充入口。
ALTER TABLE trusted_worlds ADD COLUMN IF NOT EXISTS entrypoints JSONB;
CREATE TABLE IF NOT EXISTS federation_arrivals (
  code_hash TEXT PRIMARY KEY,
  proof TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS federation_arrivals_exp ON federation_arrivals (expires_at);

-- 登录 JWT 仅引用本站会话，家园授权不下发前端。
CREATE TABLE IF NOT EXISTS federation_home_sessions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  home JSONB NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS federation_home_sessions_exp ON federation_home_sessions (expires_at);

-- database/migrations/add_federation_delivery.sql
-- 每份掉落以来源世界内的 drop.id 为稳定投递号，重启、超时和并发重试均沿用它。
-- 待发时保留原兑换码记录，防止删池时级联删除。确认后释放引用并清除加密授权。
CREATE TABLE IF NOT EXISTS federation_reward_outbox (
  delivery_id UUID PRIMARY KEY,
  local_user_id UUID NOT NULL,
  home_world_id TEXT NOT NULL,
  home_user_id UUID NOT NULL,
  code_id UUID REFERENCES reward_codes(id) ON DELETE RESTRICT,
  grant_box BYTEA,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  delivered_at TIMESTAMPTZ,
  inventory_id UUID,
  CHECK ((delivered_at IS NULL AND inventory_id IS NULL AND code_id IS NOT NULL AND grant_box IS NOT NULL)
      OR (delivered_at IS NOT NULL AND inventory_id IS NOT NULL AND code_id IS NULL AND grant_box IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_fed_rewards_due ON federation_reward_outbox(next_attempt_at)
  WHERE delivered_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_fed_rewards_home ON federation_reward_outbox(home_world_id,home_user_id)
  WHERE delivered_at IS NULL;

-- 相同的券码文本可能独立来自不同世界，不能用字符串查找、复用其他玩家的券。
CREATE TABLE IF NOT EXISTS federation_reward_receipts (
  source_world_id TEXT NOT NULL,
  delivery_id UUID NOT NULL,
  user_id UUID NOT NULL,
  inventory_id UUID NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (source_world_id, delivery_id)
);

-- 旧站未提供可验签的发奖回执。按用户隔离保管外站券码副本，不进入本地奖池或核销流程。
CREATE TABLE IF NOT EXISTS federation_legacy_bag_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_world_id TEXT NOT NULL,
  source_world_name TEXT NOT NULL,
  source_item_id UUID NOT NULL,
  reward_name VARCHAR(200) NOT NULL,
  code VARCHAR(500) NOT NULL,
  acquired_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ,
  is_used BOOLEAN NOT NULL,
  used_at TIMESTAMPTZ,
  UNIQUE (user_id, source_world_id, source_item_id),
  UNIQUE (user_id, source_world_id, code)
);

-- 记录活动报名时选择的家园，结算或取消后删除。活动表在本迁移之后才创建。
CREATE TABLE IF NOT EXISTS federation_activity_homes (
  activity_id UUID NOT NULL,
  local_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  home_world_id TEXT NOT NULL,
  home_user_id UUID NOT NULL,
  grant_box BYTEA NOT NULL,
  PRIMARY KEY (activity_id, local_user_id)
);

-- database/migrations/add_world_pickups.sql
-- ============================================================
-- add_world_pickups.sql —— 主世界定时定点发放拾取物（2026-12-23）
-- 济宁米多信息科技有限公司 版权所有 · 888@miduo100.com / 15660440944
--
-- 设计：
--   world_pickup_rules  发放规则：轮换奖池序列 + 地点策略 + 刷新间隔 + 每轮数量 / 限领 / 存活时长
--   world_pickups       每轮生成的具体拾取物；生成时不占码，玩家拾取时现场从奖池取一条可用码写背包
--   - 新一轮开始时上一轮未拾取的 active 置为 cleared（场上最多一轮的量）
--   - per_user_per_round / per_user_total 限领用 world_pickups 的 picked_by + round_no 计数
-- 所有语句幂等（IF NOT EXISTS），可重复执行。
-- ============================================================

CREATE TABLE IF NOT EXISTS world_pickup_rules (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name                  TEXT NOT NULL,
  pool_ids              JSONB NOT NULL DEFAULT '[]'::jsonb,           -- 有序奖池 id 数组，按顺序轮换
  rotate_index          INTEGER NOT NULL DEFAULT 0,                    -- 下一轮从 pool_ids 的第几个池开始试
  location_mode         TEXT NOT NULL DEFAULT 'fixed' CHECK (location_mode IN ('fixed','circle','rect')),
  fixed_points          JSONB NOT NULL DEFAULT '[]'::jsonb,            -- [{x,z}]
  center                JSONB,                                         -- {x,z}
  radius                DOUBLE PRECISION,
  bounds                JSONB,                                         -- {minX,maxX,minZ,maxZ}
  per_round_count       INTEGER NOT NULL DEFAULT 1 CHECK (per_round_count >= 1 AND per_round_count <= 50),
  refresh_interval_sec  INTEGER NOT NULL DEFAULT 600 CHECK (refresh_interval_sec >= 30 AND refresh_interval_sec <= 2592000),
  pickup_ttl_sec        INTEGER NOT NULL DEFAULT 600 CHECK (pickup_ttl_sec >= 10 AND pickup_ttl_sec <= 2592000),
  per_user_per_round    INTEGER NOT NULL DEFAULT 1 CHECK (per_user_per_round >= 0 AND per_user_per_round <= 100),
  per_user_total        INTEGER NOT NULL DEFAULT 0 CHECK (per_user_total >= 0 AND per_user_total <= 1000),
  enabled               BOOLEAN NOT NULL DEFAULT TRUE,
  current_round         INTEGER NOT NULL DEFAULT 0,
  next_round_at         TIMESTAMPTZ,
  last_round_at         TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS world_pickups (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_id     UUID NOT NULL REFERENCES world_pickup_rules(id) ON DELETE CASCADE,
  round_no    INTEGER NOT NULL,
  slot        INTEGER NOT NULL DEFAULT 0,
  pool_id     UUID REFERENCES reward_pools(id) ON DELETE SET NULL,
  position    JSONB NOT NULL DEFAULT '{"x":0,"y":0,"z":0}'::jsonb,
  spawned_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at  TIMESTAMPTZ NOT NULL,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','picked','expired','cleared')),
  picked_by   UUID,
  picked_at   TIMESTAMPTZ,
  code_id     UUID REFERENCES reward_codes(id) ON DELETE SET NULL,
  CONSTRAINT uq_world_pickups_round_slot UNIQUE (rule_id, round_no, slot)
);

CREATE INDEX IF NOT EXISTS idx_world_pickups_active ON world_pickups (status, expires_at);
CREATE INDEX IF NOT EXISTS idx_world_pickups_rule_round ON world_pickups (rule_id, round_no);
CREATE INDEX IF NOT EXISTS idx_world_pickups_picked_by ON world_pickups (picked_by, rule_id, status);

COMMENT ON TABLE world_pickup_rules IS '主世界定时发放规则：轮换奖池/地点策略/刷新间隔/每轮数量/限领';
COMMENT ON TABLE world_pickups      IS '主世界发放拾取物实例：生成不占码，拾取时现场认领 reward_codes 写 player_inventory';

-- database/migrations/add_scene_reward_total_cap.sql
-- 场景奖励规则：新增「场景总上限」total_cap（NULL=不限，正整数=该规则全场景最多发这么多份）
ALTER TABLE scene_reward_rules ADD COLUMN IF NOT EXISTS total_cap integer;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_scene_reward_rules_total_cap') THEN
    ALTER TABLE scene_reward_rules ADD CONSTRAINT chk_scene_reward_rules_total_cap CHECK (total_cap IS NULL OR total_cap >= 1);
  END IF;
END $$;

-- database/migrations/20261226_pets.sql
-- =====================================================================
-- 公共宠物空间 · 一期 数据迁移（2026-12-26）
-- 济宁米多信息科技有限公司 版权所有
-- 只做两件事：新建 pet_profiles + custom_npcs 加 click_action 列（幂等）
-- =====================================================================

CREATE TABLE IF NOT EXISTS pet_profiles (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name              VARCHAR(20) NOT NULL,
  message           VARCHAR(60),
  status            VARCHAR(16) NOT NULL DEFAULT 'pending',   -- pending/building/ready/rejected
  reject_reason     VARCHAR(200),
  photos            JSONB NOT NULL DEFAULT '[]',              -- [{slot, full, thumb}]
  model_url         TEXT,                                     -- 空 = 照片态
  model_anims       JSONB,                                    -- {idle:'...', run:'...'}
  pos_x REAL, pos_z REAL, pos_y REAL,
  like_count        INT NOT NULL DEFAULT 0,
  pet_count         INT NOT NULL DEFAULT 0,
  origin_world_url  TEXT,                                     -- NULL=本世界原生；非空=跨世界副本
  origin_pet_id     UUID,
  origin_world_name VARCHAR(100),
  hidden            BOOLEAN NOT NULL DEFAULT false,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by       INTEGER,
  reviewed_at       TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_pet_profiles_user   ON pet_profiles(user_id);
CREATE INDEX IF NOT EXISTS idx_pet_profiles_status ON pet_profiles(status);
CREATE INDEX IF NOT EXISTS idx_pet_profiles_world  ON pet_profiles(status, hidden, pos_x, pos_z);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pets_origin ON pet_profiles(user_id, origin_world_url, origin_pet_id)
  WHERE origin_pet_id IS NOT NULL;

ALTER TABLE custom_npcs ADD COLUMN IF NOT EXISTS click_action VARCHAR(32);

-- database/migrations/20261230_pet_sound_profile.sql
-- 只记录声音偏好。auto 只认模型声明的物种，照片及未知模型默认无声。
ALTER TABLE pet_profiles
  ADD COLUMN IF NOT EXISTS sound_profile VARCHAR(8) NOT NULL DEFAULT 'auto'
  CHECK (sound_profile IN ('auto', 'off', 'cat', 'dog'));

-- database/migrations/20270101_pet_profiles.sql
-- 公开资料均为玩家主动提供，旧照片不回填、不自动送识别。
ALTER TABLE pet_profiles
  ADD COLUMN IF NOT EXISTS appearance VARCHAR(120),
  ADD COLUMN IF NOT EXISTS owner_alias VARCHAR(20),
  ADD COLUMN IF NOT EXISTS appearance_revision BIGINT NOT NULL DEFAULT 0;

-- database/migrations/add_localization.sql
-- No changes to source text, account tables or any NPC data.
CREATE TABLE IF NOT EXISTS language_preferences (
  account_kind text NOT NULL CHECK (account_kind IN ('admin','player')),
  account_id text NOT NULL,
  language varchar(5) NOT NULL CHECK (language IN ('zh-CN','en-US')),
  PRIMARY KEY(account_kind,account_id)
);

CREATE TABLE IF NOT EXISTS translation_daily_usage (
  day date PRIMARY KEY,
  requests integer NOT NULL DEFAULT 0
);

-- Only administrator-published, public display strings belong here.
CREATE TABLE IF NOT EXISTS display_translations (
  kind varchar(24) NOT NULL,
  original text NOT NULL,
  source_locale varchar(5) NOT NULL CHECK (source_locale IN ('zh-CN','en-US')),
  translation text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(kind,original)
);

-- database/migrations/add_mcp_admin.sql
-- Per-installation capability grants. No bearer secrets or business data in the audit trail.
CREATE TABLE IF NOT EXISTS mcp_admin_settings (
  site text PRIMARY KEY, enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS mcp_admin_tokens (
  id uuid PRIMARY KEY, site text NOT NULL REFERENCES mcp_admin_settings(site),
  admin_id integer NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  name text NOT NULL, prefix text NOT NULL, token_hash text UNIQUE NOT NULL,
  scopes text[] NOT NULL, allow_write boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
  last_seen_at timestamptz, revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS mcp_admin_tokens_owner ON mcp_admin_tokens (site, admin_id, created_at DESC);
-- Previously issued clients needed an independent browser approval. Never promote those grants.
ALTER TABLE mcp_admin_tokens
  ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'legacy',
  ADD COLUMN IF NOT EXISTS pair_until timestamptz,
  ADD COLUMN IF NOT EXISTS pair_binding text;
CREATE TABLE IF NOT EXISTS mcp_admin_approvals (
  id uuid PRIMARY KEY, token_id uuid NOT NULL REFERENCES mcp_admin_tokens(id) ON DELETE CASCADE,
  tool text NOT NULL, request_id text NOT NULL, args jsonb NOT NULL, preview jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending', result jsonb, created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '10 minutes'), decided_at timestamptz,
  UNIQUE (token_id,request_id)
);
CREATE INDEX IF NOT EXISTS mcp_admin_queue ON mcp_admin_approvals (token_id, status, created_at DESC);
CREATE TABLE IF NOT EXISTS mcp_admin_log (
  id bigserial PRIMARY KEY, site text NOT NULL, admin_id integer NOT NULL,
  token_id uuid, action text NOT NULL, status text NOT NULL,
  approval_id uuid, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mcp_admin_log_owner ON mcp_admin_log (site,admin_id,id DESC);

-- Capture changes from the browser, federation service and MCP equally, without recording keys.
CREATE TABLE IF NOT EXISTS mcp_trust_events (
  id bigserial PRIMARY KEY, world_id text NOT NULL, previous_world_id text, world_name text,
  event_type text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mcp_trust_events_recent ON mcp_trust_events (created_at DESC);
CREATE OR REPLACE FUNCTION record_mcp_trust_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE kind text; previous_id text;
BEGIN
  IF TG_TABLE_NAME = 'pending_trust_requests' THEN
    kind := CASE NEW.status WHEN 'pending' THEN 'requested' WHEN 'approved' THEN 'approved'
                         WHEN 'rejected' THEN 'rejected' END;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO mcp_trust_events (world_id,world_name,event_type) VALUES (OLD.world_id,OLD.world_name,'removed');
    RETURN OLD;
  ELSIF TG_OP = 'INSERT' THEN kind := 'added';
  ELSIF OLD.world_id IS DISTINCT FROM NEW.world_id THEN
    kind := 'rebound';
    previous_id := OLD.world_id;
  ELSIF OLD.enabled IS DISTINCT FROM NEW.enabled THEN
    kind := CASE WHEN NEW.enabled THEN 'enabled' ELSE 'disabled' END;
  END IF;
  IF kind IS NOT NULL THEN
    INSERT INTO mcp_trust_events(world_id,previous_world_id,world_name,event_type)
      VALUES (NEW.world_id,previous_id,NEW.world_name,kind);
  END IF;
  RETURN NEW;
END $$;
DO $$
BEGIN
  IF to_regclass('trusted_worlds') IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM pg_trigger WHERE tgname='mcp_trust_changes' AND tgrelid=to_regclass('trusted_worlds')) THEN
    CREATE TRIGGER mcp_trust_changes AFTER INSERT OR UPDATE OR DELETE ON trusted_worlds
      FOR EACH ROW EXECUTE FUNCTION record_mcp_trust_event();
  END IF;
  IF to_regclass('pending_trust_requests') IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM pg_trigger WHERE tgname='mcp_trust_requests' AND tgrelid=to_regclass('pending_trust_requests')) THEN
    CREATE TRIGGER mcp_trust_requests AFTER INSERT OR UPDATE ON pending_trust_requests
      FOR EACH ROW EXECUTE FUNCTION record_mcp_trust_event();
  END IF;
END $$;

-- database/migrations/add_monster_management.sql
-- 怪物活动时段、重生和移动。只扩展列，保留旧怪的生死、血量、位置和原有路线。
-- 部分由 init.sql 创建的库没有 move_range / patrol_mode / patrol_path。
ALTER TABLE monsters
  ADD COLUMN IF NOT EXISTS move_range DOUBLE PRECISION DEFAULT 10,
  ADD COLUMN IF NOT EXISTS patrol_mode VARCHAR(20) DEFAULT 'random',
  ADD COLUMN IF NOT EXISTS patrol_path JSONB,
  ADD COLUMN IF NOT EXISTS motion_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS schedule_mode TEXT NOT NULL DEFAULT 'always' CHECK (schedule_mode IN ('always', 'window', 'daily')),
  ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ends_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS daily_start TEXT,
  ADD COLUMN IF NOT EXISTS daily_end TEXT,
  ADD COLUMN IF NOT EXISTS round_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS respawn_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS kill_count INTEGER NOT NULL DEFAULT 0;

-- database/migrations/add_custom_npc_studio.sql
-- 定制 NPC 工作室。兼容原 UUID 表与早期 init.sql 的 SERIAL 表。
CREATE TABLE IF NOT EXISTS custom_npcs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(100) NOT NULL
);

ALTER TABLE custom_npcs
  ADD COLUMN IF NOT EXISTS avatar_emoji VARCHAR(10) DEFAULT '🤖',
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS world_name VARCHAR(100),
  ADD COLUMN IF NOT EXISTS tag VARCHAR(100),
  ADD COLUMN IF NOT EXISTS position JSONB,
  ADD COLUMN IF NOT EXISTS position_set BOOLEAN,
  ADD COLUMN IF NOT EXISTS ai_provider VARCHAR(50),
  ADD COLUMN IF NOT EXISTS ai_model VARCHAR(200),
  ADD COLUMN IF NOT EXISTS ai_endpoint TEXT,
  ADD COLUMN IF NOT EXISTS ai_key TEXT,
  ADD COLUMN IF NOT EXISTS system_prompt TEXT,
  ADD COLUMN IF NOT EXISTS shape_code TEXT,
  ADD COLUMN IF NOT EXISTS shape_desc TEXT,
  ADD COLUMN IF NOT EXISTS detect_range INTEGER DEFAULT 10,
  ADD COLUMN IF NOT EXISTS approach_range INTEGER DEFAULT 5,
  ADD COLUMN IF NOT EXISTS greeting TEXT,
  ADD COLUMN IF NOT EXISTS farewell TEXT,
  ADD COLUMN IF NOT EXISTS greet_trigger VARCHAR(20) DEFAULT 'approach',
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS roam BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS face_player BOOLEAN DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS click_action VARCHAR(32),
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN IF NOT EXISTS created_by VARCHAR(100),
  ADD COLUMN IF NOT EXISTS shape_id VARCHAR(20) NOT NULL DEFAULT 'guide',
  ADD COLUMN IF NOT EXISTS appearance_type VARCHAR(12) NOT NULL DEFAULT 'model',
  ADD COLUMN IF NOT EXISTS image_url TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS status VARCHAR(16),
  ADD COLUMN IF NOT EXISTS chat_mode VARCHAR(16) NOT NULL DEFAULT 'fixed',
  ADD COLUMN IF NOT EXISTS faq JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS translations JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS fallback_reply TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS auto_ground BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS voice_enabled BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'custom_npcs'::regclass AND attname = 'npc_id' AND NOT attisdropped) THEN
    ALTER TABLE custom_npcs ALTER COLUMN npc_id SET DEFAULT gen_random_uuid()::text;
    UPDATE custom_npcs SET position = jsonb_build_object('x', position_x, 'y', position_y, 'z', position_z)
     WHERE position IS NULL;
  END IF;
END $$;

-- 旧表的 is_active 默认真，不能用它把未发布的半成品放到世界中。保留原宠物入口。
UPDATE custom_npcs SET
  status = CASE WHEN click_action = 'pet_upload' THEN CASE WHEN is_active THEN 'published' ELSE 'disabled' END ELSE 'draft' END,
  is_active = COALESCE(click_action = 'pet_upload' AND is_active, FALSE),
  chat_mode = CASE WHEN COALESCE(ai_endpoint, '') <> '' AND COALESCE(ai_model, '') <> '' THEN 'ai' ELSE 'fixed' END
WHERE status IS NULL;

UPDATE custom_npcs SET position_set = COALESCE(click_action = 'pet_upload' OR
  (position -> 'x') <> '0'::jsonb OR (position -> 'z') <> '0'::jsonb OR (position -> 'y') <> '0'::jsonb, FALSE)
WHERE position_set IS NULL;
UPDATE custom_npcs SET click_action = 'chat' WHERE click_action IS NULL OR click_action = '';
ALTER TABLE custom_npcs
  ALTER COLUMN position SET DEFAULT '{"x":0,"y":0,"z":0}',
  ALTER COLUMN position_set SET DEFAULT FALSE,
  ALTER COLUMN position_set SET NOT NULL,
  ALTER COLUMN click_action SET DEFAULT 'chat',
  ALTER COLUMN status SET DEFAULT 'draft',
  ALTER COLUMN status SET NOT NULL,
  ALTER COLUMN is_active SET DEFAULT FALSE;

-- 仅统计正式模型调用，不保存对话原文、玩家信息或上游错误正文。
-- 从主表继承编号类型，兼容 UUID 与早期的整型主键。
DO $$
BEGIN
  IF to_regclass('custom_npc_usage') IS NULL THEN
    CREATE TABLE custom_npc_usage AS SELECT id AS npc_id FROM custom_npcs WITH NO DATA;
    ALTER TABLE custom_npc_usage
      ADD PRIMARY KEY (npc_id),
      ADD FOREIGN KEY (npc_id) REFERENCES custom_npcs(id) ON DELETE CASCADE,
      ADD COLUMN calls BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN failures BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN tokens BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN metered BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN last_failure TEXT,
      ADD COLUMN failed_at TIMESTAMPTZ;
  END IF;
END $$;

-- database/migrations/add_portal_localization.sql
ALTER TABLE portals
  ADD COLUMN IF NOT EXISTS source_locale varchar(5),
  ADD COLUMN IF NOT EXISTS translations jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $align_ids$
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
-- END GENERATED INSTALL MIGRATIONS
