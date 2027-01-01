// Keep the selected tab in browser history without putting search terms or form data in URLs.
window.AdminNavigation = (() => {
  const drafts = new Set();
  const initialized = new WeakSet();
  const activePage = () => document.querySelector('.page.active')?.id.slice(5);
  let pending = '', restoring = false, loadingTab = false;
  function tabId(button) {
    if (button?.id === 'at-tab') return 'terrain';
    return button?.getAttribute('onclick')?.match(/switchSubTab\('[^']+','([^']+)'/)?.[1] || '';
  }
  function tab(page, selected) {
    const root = document.getElementById('page-' + page);
    const choices = [...root.querySelectorAll('.sub-tab')].filter(b => tabId(b));
    return choices.find(b => tabId(b) === selected) ||
      (page === 'config' ? choices[0] : choices.find(b=>b.classList.contains('active')) || choices[0]);
  }
  const position = new Map();
  let current = 'dashboard';
  function remember(page, sub) {
    const dest = page + (sub ? '/' + sub : '');
    if (current === dest) return;
    position.set(current, window.scrollY);
    current = dest;
    if (!restoring) history.pushState({adminView:dest},'', '#admin/' + dest);
    window.scrollTo(0,0);
    if (restoring && position.has(dest)) {
      requestAnimationFrame(() => { if (current === dest) window.scrollTo(0,position.get(dest)); });
    }
  }
  function enter(name) {
    remember(name,tabId(tab(name,pending)));
    for (const item of document.querySelectorAll('.sidebar-nav .nav-item')) {
      if (item.classList.contains('active')) {
        item.setAttribute('aria-current','page');
        if (item.hidden) item._section?.click();
        const rect = item.getBoundingClientRect();
        const navRect = item.parentElement.getBoundingClientRect();
        if (rect.top < navRect.top || rect.bottom > navRect.bottom) item.scrollIntoView({block:'nearest'});
      } else item.removeAttribute('aria-current');
    }
  }
  function loadTab(name) {
    const button = tab(name,pending);
    if (!button) return;
    loadingTab = true;
    try { button.click(); } finally { loadingTab = false; }
  }
  function sub(name,id) {
    if (!loadingTab && activePage() === name) remember(name,id);
  }
  function open(page,id = '') {
    pending = id;
    try { window.showPage(page); } finally { pending = ''; }
  }
  function restore() {
    const match = location.hash.match(/^#admin\/([\w-]+)(?:\/([\w-]+))?$/);
    const name = location.hash === '#gameplay' ? 'gameplay' : match?.[1] || 'dashboard';
    if (!document.getElementById('page-' + name)?.classList.contains('page')) return;
    restoring = true;
    try { open(name,match?.[2]); } finally { restoring = false; }
  }
  function setup(nav) {
    let group;
    for (const el of nav.children) {
      if (el.classList.contains('nav-section-label')) group=el;
      if (!group || (!el.classList.contains('nav-item') && el !== group)) continue;
      if (initialized.has(el)) continue;
      initialized.add(el);
      el.tabIndex=0;
      el.setAttribute('role','button');
      if (!el.hasAttribute('onkeydown')) el.addEventListener('keydown',evt=>{
        if (evt.key === 'Enter' || evt.key === ' ') { evt.preventDefault(); el.click(); }
      });
      if (el === group) {
        el.setAttribute('aria-expanded','true');
        el.addEventListener('click',()=>{
          const hide = el.getAttribute('aria-expanded') === 'true';
          el.setAttribute('aria-expanded',String(!hide));
          for (const child of nav.children) if (child._section === el) child.hidden=hide;
        });
      } else {
        el._section=group;
        el.hidden = group.getAttribute('aria-expanded') === 'false';
        if (el.classList.contains('active')) el.setAttribute('aria-current','page');
      }
    }
  }
  function watchDraft(event) {
    if (event.target.matches('[id^="ws-"],[id^="seo-"],[id^="filing-"]')) {
      const parent = event.target.closest('#config-sub-sys-config,#config-sub-seo,#config-sub-filings');
      if (parent) drafts.add(parent.id.slice('config-sub-'.length));
    }
  }
  function reload(id, action) {
    if (drafts.has(id) && !confirm(adminText('重新加载会丢失未保存的修改，确定继续？','Discard unsaved changes and reload?'))) return;
    drafts.delete(id);
    action();
  }
  document.addEventListener('DOMContentLoaded',()=>{
    const nav = document.querySelector('.sidebar-nav');
    setup(nav);
    new MutationObserver(()=>setup(nav)).observe(nav,{childList:true});
    document.addEventListener('input',watchDraft);
    document.addEventListener('change',watchDraft);
    history.scrollRestoration = 'manual';
    window.addEventListener('popstate',restore);
    if (location.hash.startsWith('#admin/') || location.hash === '#gameplay') window.i18n.init().then(restore);
  });
  return {enter,loadTab,sub,open,reload,dirty:id=>drafts.has(id),saved:id=>drafts.delete(id)};
})();
