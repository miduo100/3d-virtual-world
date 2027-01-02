/**
 * 个人语言与站点默认值分开。旧 locale 是服务器缓存，不能用它推断用户偏好。
 * 公共入口、作品外壳共享玩家选择，后台与各编辑器共享管理员选择。
 */
class I18n {
  constructor() {
    this.admin = /\/(?:admin(?:_login)?|world_editor|ui_controls_editor|ai_motion_factory|character_editor|subscription)\.html$/i.test(location.pathname);
    this.baseKey = 'genesis.locale.' + (this.admin ? 'admin' : 'player');
    this.translations = {};
    this.callbacks = [];
    this.initialized = false;
    this._revision = 0;
    this.currentLocale = this.getStoredLocale() || this.browserLocale() || 'zh-CN';
    this.pending = {};
  }

  valid(value) { return ['zh-CN', 'en-US'].includes(value); }
  read(key) { try { return localStorage.getItem(key); } catch (_) { return null; } }

  account() {
    try {
      const token = this.read(this.admin ? 'adminToken' : 'token');
      const id = this.admin ? JSON.parse(this.read('adminUser') || '{}').id : this.read('userId');
      if (token && id) return {
        key: this.baseKey + '.' + id, token,
        path: '/api/language-preferences/' + (this.admin ? 'admin' : 'player')
      };
    } catch (_) { /* 游客或登录信息尚未就绪 */ }
    return null;
  }

  getStoredLocale() {
    const account = this.account();
    const saved = account && this.read(account.key);
    if (this.valid(saved)) return saved;
    const value = this.read(this.baseKey);
    return this.valid(value) ? value : null;
  }

  browserLocale() {
    for (const tag of (navigator.languages?.length ? navigator.languages : [navigator.language])) {
      if (/^zh(?:-|$)/i.test(tag)) return 'zh-CN';
      if (/^en(?:-|$)/i.test(tag)) return 'en-US';
    }
    return null;
  }

  async _readRemote(url, token) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1800);
    try {
      const res = await fetch(url, { cache: 'no-store', signal: controller.signal,
        headers: token ? { Authorization: 'Bearer ' + token } : {} });
      if (res.ok) {
        const locale = (await res.json()).language;
        if (this.valid(locale)) return locale;
      }
    } catch (_) { /* 离线也可以使用本地偏好 */ }
    finally { clearTimeout(timeout); }
    return null;
  }

  sameAccount(snapshot) {
    const current = this.account();
    return current?.key === snapshot?.key && current?.token === snapshot?.token;
  }

  async fetchLocaleFromServer(account, revision) {
    if (account) {
      // 上次离线或在登录页刚选过语言，优先保留本地选择并重试同步。
      const queued = this.read(account.key + '.pending');
      const cached = this.read(account.key);
      if (this.valid(queued) && queued === cached) {
        this._queueSave(account, queued);
        return queued;
      }
      const remote = await this._readRemote(account.path, account.token);
      if (remote && revision === this._revision && this.sameAccount(account) &&
          this.read(account.key) === cached && !this.read(account.key + '.pending')) {
        try { localStorage.setItem(account.key, remote); } catch (_) {}
        return remote;
      }
    }
    return this.getStoredLocale() || this.browserLocale() ||
      await this._readRemote('/api/config/language') || 'zh-CN';
  }

  init() {
    if (this.initialized) return Promise.resolve(true);
    if (!this._initPromise) {
      this._initPromise = this.syncAccount().finally(() => { this._initPromise = null; });
    }
    return this._initPromise;
  }

  // 无刷新登录/退出时重新读取对应账号偏好。过期请求不能替新账号设置语言。
  async syncAccount() {
    const revision = ++this._revision;
    const account = this.account();
    let locale = await this.fetchLocaleFromServer(account, revision);
    if (!await this._loadTranslations(locale)) {
      locale = locale === 'zh-CN' ? 'en-US' : 'zh-CN';
      if (!await this._loadTranslations(locale)) return false;
    }
    if (this.contentReady) await this.contentReady;
    if (!this.sameAccount(account)) {
      if (!this.initialized && revision === this._revision) return this.syncAccount();
      return this.initialized;
    }
    if (!this.initialized || (revision === this._revision && locale !== this.currentLocale)) this._activate(locale);
    return this.initialized;
  }

  async _loadTranslations(locale) {
    if (this.translations[locale]) return true;
    if (!this.pending[locale]) {
      this.pending[locale] = (async () => {
        const response = await fetch('/i18n/' + locale + '.json', { cache: 'no-store' });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const pack = await response.json();
        if (!pack || typeof pack !== 'object' || !pack.language_switch) throw new Error('Invalid locale');
        this.translations[locale] = pack;
        return true;
      })().catch(err => {
        console.warn('[i18n]', locale, err.message);
        return false;
      }).finally(() => { delete this.pending[locale]; });
    }
    return this.pending[locale];
  }

  _activate(locale) {
    this.currentLocale = locale;
    this.initialized = true;
    document.documentElement.lang = locale;
    this.callbacks.slice().forEach(cb => {
      try { cb(locale); } catch (e) { console.error('[i18n] callback error:', e); }
    });
    window.dispatchEvent(new CustomEvent('genesis:locale', { detail: { locale } }));
  }

  _queueSave(account, locale) {
    // 同一页内按顺序提交，避免快速连点时较慢的旧请求覆盖新选择。
    this._save = (this._save || Promise.resolve()).then(async () => {
      if (!this.sameAccount(account) || this.read(account.key) !== locale) return;
      const res = await fetch(account.path, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + account.token },
        body: JSON.stringify({ language: locale }), keepalive: true
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      if (this.sameAccount(account) && this.read(account.key + '.pending') === locale) {
        localStorage.removeItem(account.key + '.pending');
      }
    }).catch(e => console.warn('[i18n] Preference saved locally only', e.message));
  }

  async setLocaleLocal(locale, { persist = true } = {}) {
    if (!this.valid(locale)) return false;
    const account = this.account();
    const revision = ++this._revision;
    // Pick up glossary changes made in a separate MCP conversation, even in an open tab.
    const [loaded] = await Promise.all([this._loadTranslations(locale), this.refreshContent?.()]);
    if (!loaded || revision !== this._revision || !this.sameAccount(account)) return false;
    if (persist) {
      try {
        if (account) {
          localStorage.setItem(account.key, locale);
          localStorage.setItem(account.key + '.pending', locale);
        }
        if (!account || this.admin) localStorage.setItem(this.baseKey, locale);
        if (this.admin) localStorage.setItem('adminLoginLang', locale === 'zh-CN' ? 'zh' : 'en');
      } catch (_) {}
      if (account) this._queueSave(account, locale);
    }
    if (!this.initialized || locale !== this.currentLocale) this._activate(locale);
    return true;
  }

  // 仅供后台站点默认语言设置调用。
  async setLocaleToServer(locale) {
    const token = this.read('adminToken');
    if (!this.valid(locale) || !token) return false;
    try {
      const res = await fetch('/api/config/language', {
        method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ language: locale })
      });
      return res.ok;
    } catch (_) { return false; }
  }

  /**
   * 注册语言切换回调
   */
  onLocaleChange(callback) {
    if (typeof callback === 'function') {
      this.callbacks.push(callback);
    }
  }

  /**
   * 翻译函数
   * @param {string} key - 点分隔的翻译键，如 "admin.title"、"world.health"
   * @returns {string} 翻译后的文字
   */
  t(key) {
    if (!this.initialized) return key;

    const keys = key.split('.');
    let result = this.translations[this.currentLocale];

    for (const k of keys) {
      if (result && typeof result === 'object' && k in result) {
        result = result[k];
      } else {
        console.warn(`[i18n] 缺少翻译: ${key}`);
        return key;
      }
    }

    return typeof result === 'string' ? result : key;
  }

  /**
   * 带参数替换的翻译
   * @param {string} key - 翻译键
   * @param {Object} params - 参数对象，如 { count: 20 }
   */
  tp(key, params = {}) {
    let text = this.t(key);
    if (params && typeof text === 'string') {
      Object.keys(params).forEach(param => {
        text = text.split(`{{${param}}}`).join(String(params[param]));
      });
    }
    return text;
  }

  /**
   * 获取语言切换器的显示文字（显示对方的语言）
   * 中文界面 → 返回 "Language"
   * 英文界面 → 返回 "语言"
   */
  getSwitchText() {
    return this.t('language_switch');
  }

  /**
   * 获取当前语言代码
   */
  getCurrentLocale() {
    return this.currentLocale;
  }
}

// 创建全局实例
window.i18n = new I18n();
