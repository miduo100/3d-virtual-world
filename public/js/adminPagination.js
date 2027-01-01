// Shared controls for admin lists. Handlers receive a one-based page and page size.
window.AdminPagination = (() => {
  const hosts = new WeakMap();
  const resolve = host => typeof host === 'string' ? document.getElementById(host) : host;
  const t = (zh, en) => window.adminText ? window.adminText(zh, en) : zh;
  function make(tag, label, cls) {
    const node = document.createElement(tag);
    if (label) node.textContent = label;
    if (cls) node.className = cls;
    return node;
  }
  function render(host, opts) {
    const box = resolve(host);
    if (!box) return;
    const {onChange} = opts;
    const size = Number(opts.pageSize) || 20;
    const total = Math.max(0, Number(opts.total) || 0);
    const pages = Math.ceil(total/size) || 1;
    const page = Math.max(1, Math.min(pages, Number(opts.page) || 1));
    box.classList.add('ap-bar');
    box.setAttribute('role','group');
    box.setAttribute('aria-label', t('列表分页', 'Pagination'));
    const move = (n, s = size) => {
      const dest = Math.max(1, Math.min(pages, Math.round(Number(n) || 1)));
      if (dest !== page || s !== size) {
        const top = box._apTop || box;
        if (top.getBoundingClientRect().top < 68) top.scrollIntoView({block:'start'});
        onChange(dest, s);
      }
    };
    const button = (label, n, disabled) => {
      const b = make('button', label);
      b.type = 'button';
      b.disabled = disabled;
      b.onclick = () => move(n);
      return b;
    };
    const start = total ? (page-1)*size+1 : 0;
    const range = start + '–' + Math.min(page*size, total);
    const summary = make('span', t('共 ' + total + ' 条', total + ' results') +
      (total ? '  ·  ' + range : ''), 'ap-total');
    summary.setAttribute('aria-live','polite');
    const sizes = make('select');
    sizes.setAttribute('aria-label', t('每页条数','Page size'));
    for (const n of new Set([20,50,100,size])) {
      sizes.add(new Option(t(n + ' 条/页', n + ' / page'), n, false, n === size));
    }
    sizes.onchange = () => move(1, Number(sizes.value));
    const controls = make('div', '', 'ap-controls');
    const position = make('strong', page + ' / ' + pages);
    controls.append(button(t('首页','First'),1,page===1),
      button(t('上一页','Previous'),page-1,page===1),position,
      button(t('下一页','Next'),page+1,page===pages),
      button(t('末页','Last'),pages,page===pages));
    box.replaceChildren(summary, sizes, controls);
    if (pages > 1) {
      const group = make('div','','ap-jump');
      const target = make('input');
      target.type = 'number';
      target.min = '1'; target.max = String(pages); target.value = String(page);
      target.setAttribute('aria-label', t('跳转页码','Page number'));
      const jump = make('button', t('跳转','Go'));
      jump.type = 'button';
      jump.onclick = () => { if (target.value) move(target.value); };
      target.onkeydown = event => {
        if (event.key === 'Enter') { event.preventDefault(); jump.click(); }
      };
      group.append(target,jump);
      box.append(group);
    }
  }
  function mount(host, opts) {
    const content = resolve(host);
    if (!content || !content.parentElement) return;
    let pair = hosts.get(content);
    if (!pair || pair[0].parentElement !== content.parentElement) {
      pair = [make('div'),make('div')];
      content.before(pair[0]);
      content.after(pair[1]);
      pair[1]._apTop = pair[0];
      hosts.set(content,pair);
    }
    for (const bar of pair) render(bar,opts);
    pair[1].hidden = Number(opts.total) <= 10;
    if (content.matches('.table-wrap') || content.querySelector(':scope > table')) {
      content.classList.add('ap-scroll');
      content.scrollTop = 0;
    }
  }
  function clear(host) {
    const content = resolve(host);
    const pair = hosts.get(content);
    if (pair) { pair.forEach(bar=>bar.remove()); hosts.delete(content); }
  }
  return {render,mount,clear};
})();
