(() => {
  'use strict';
  const editor = window.EditorGeometry = window.EditorGeometry || {};
  const node = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    if (tag === 'button') el.type = 'button';
    return el;
  };

  // Only request visible cards. Cache detached bitmaps, never rows or meshes.
  function previews(signal, cache, t) {
    const waiting = new Set();
    let running = 0;
    const observer = new IntersectionObserver(entries => {
      for (const {target, isIntersecting} of entries) {
        if (isIntersecting) waiting.add(target);
        else waiting.delete(target);
      }
      pump();
    });
    signal.addEventListener('abort', () => {
      observer.disconnect();
      waiting.clear();
    }, {once:true});
    function pump() {
      while (!signal.aborted && running < 2 && waiting.size) {
        const frame = waiting.values().next().value;
        waiting.delete(frame);
        observer.unobserve(frame);
        running++;
        draw(frame).finally(() => { running--; pump(); });
      }
    }
    async function draw(frame) {
      const id = frame.dataset.model;
      try {
        let image = cache.get(id);
        if (!image) {
          const data = await window.GeometryStudio.request(id, null, signal);
          const parts = data.building?.geometry_data?.components;
          if (signal.aborted) return;
          if (!Array.isArray(parts) || !parts.length) {
            frame.textContent = t('没有可用的几何部件', 'No usable geometry');
            for (const button of frame.closest('.egl-card').querySelectorAll('button')) {
              button.disabled = true;
              button.title = frame.textContent;
            }
            return;
          }
          await new Promise(requestAnimationFrame);
          if (signal.aborted) return;
          image = node('canvas');
          image.width = 216;
          image.height = 144;
          window.GeometryStudioPreview.thumbnail(image, parts);
        }
        cache.delete(id);
        cache.set(id, image);
        if (cache.size > 24) cache.delete(cache.keys().next().value);
        const canvas = image.cloneNode();
        canvas.getContext('2d').drawImage(image, 0, 0);
        frame.replaceChildren(canvas);
      } catch {
        if (!signal.aborted) frame.textContent = t('暂无缩略图', 'No thumbnail');
      }
    }
    return observer;
  }

  editor.createLibrary = (host, {onInspect, onPlace, t, templateName}) => {
    const cache = new Map();
    const root = node('section', 'egl-library');
    const tools = node('div', 'egl-tools');
    const search = node('input'), reload = node('button', 'egl-reload', '↻');
    search.type = 'search';
    search.maxLength = 100;
    search.autocomplete = 'off';
    const list = node('div', 'egl-list'), pager = node('div', 'egl-pager');
    const count = node('span'), pages = node('span');
    const back = node('button', '', '‹'), next = node('button', '', '›');
    count.setAttribute('aria-live', 'polite');
    tools.append(search, reload);
    pager.append(count, back, pages, next);
    root.append(tools, list, pager);
    host.replaceChildren(root);
    let page = 1, timer, pending, lastQuery, scroll = 0;
    list.onscroll = () => { scroll = list.scrollTop; };

    function card(row, observer) {
      row.template_id = row.templateId;
      const item = node('article', 'egl-card');
      const name = row.name || '#' + row.id;
      const kind = row.templateId==='landmark' ? t('地标','Landmark') : templateName(row.templateId);
      const inspect = node('button', 'egl-inspect');
      const frame = node('span', 'egl-frame', '···');
      frame.dataset.model = row.id;
      frame.setAttribute('aria-hidden','true');
      inspect.append(frame, node('strong', '', name));
      inspect.title = t('预览', 'Preview') + ' · ' + name + ' · #' + row.id;
      inspect.setAttribute('aria-label', inspect.title);
      inspect.onclick = () => onInspect(row);
      const meta = node('div', 'egl-meta');
      const label = node('span', '', kind);
      label.title = kind + ' · #' + row.id;
      const add = node('button', 'egl-add', t('＋ 加入', '+ Add'));
      add.title = t('加入场景', 'Add to scene') + ' · ' + name;
      add.onclick = async () => {
        add.disabled = true;
        try { await onPlace(row); }
        finally { add.disabled = false; }
      };
      meta.append(label, add);
      item.append(inspect, meta);
      observer.observe(frame);
      return item;
    }

    function suspend() {
      clearTimeout(timer);
      pending?.abort();
    }
    function message(text) {
      const status = node('p', 'egl-note', text);
      status.setAttribute('role','status');
      list.replaceChildren(status);
    }
    async function refresh(reset = false) {
      suspend();
      if (reset) { page = 1; search.value = ''; }
      pending = new AbortController();
      const {signal} = pending;
      const q = search.value.trim();
      const params = new URLSearchParams({page, pageSize:12, order:'editor', q}).toString();
      const offset = !reset && params === lastQuery ? scroll : 0;
      search.placeholder = t('搜索模型名、模板或 ID', 'Name, template or ID');
      search.setAttribute('aria-label', search.placeholder);
      reload.title = t('刷新模型库', 'Refresh library');
      back.title = t('上一页', 'Previous page');
      next.title = t('下一页', 'Next page');
      for (const button of [reload, back, next]) button.setAttribute('aria-label', button.title);
      pager.hidden = true;
      message(t('正在加载…', 'Loading…'));
      try {
        const res = await fetch('/api/admin/geometry-buildings?' + params, {
          signal, headers:window.__editorAuthHeaders(), cache:'no-store'
        });
        if (signal.aborted) return;
        if (res.status === 401 || res.status === 403) {
          window.GeometryStudio.onUnauthorized?.();
          return message(t('请重新登录后台', 'Sign in to the admin console again'));
        }
        if (!res.ok) throw Error('Library ' + res.status);
        const data = await res.json();
        if (signal.aborted) return;
        page = data.page;
        if (!data.rows.length) return message(q ? t('没有匹配的模型', 'No matching models') :
          t('还没有模型，试试生成一款吧', 'No saved models. Generate one to get started.'));
        const last = Math.ceil(data.total / data.pageSize);
        count.textContent = t('共 ' + data.total + ' 个', data.total + ' total');
        pages.textContent = page + ' / ' + last;
        back.disabled = page <= 1;
        next.disabled = page >= last;
        pager.hidden = false;
        const observer = previews(signal, cache, t);
        list.replaceChildren(...data.rows.map(row => card(row, observer)));
        lastQuery = params;
        list.scrollTop = offset;
      } catch {
        if (!signal.aborted) message(t('模型库加载失败，请点击刷新重试', 'Could not load models. Click refresh to retry.'));
      }
    }
    reload.onclick = () => { cache.clear(); refresh(); };
    back.onclick = () => { page--; refresh(); };
    next.onclick = () => { page++; refresh(); };
    search.oninput = search.oncompositionend = event => {
      clearTimeout(timer);
      if (event.isComposing) return;
      page = 1;
      timer = setTimeout(refresh, 230);
    };
    search.onkeydown = event => {
      event.stopPropagation();
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        page = 1;
        refresh();
      }
    };
    return {refresh, suspend};
  };
})();
