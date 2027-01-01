// The world editor is created asynchronously for administrators only. Authorization
// remains in the admin app. Nothing from the world login travels in this link.
(() => {
  'use strict';
  function mount() {
    const anchor = document.querySelector('#admin-building-panel #toggle-admin-mode');
    if (!anchor) return false;
    if (document.getElementById('world-mcp-center')) return true;
    const link = document.createElement('a');
    link.id = 'world-mcp-center';
    link.href = '/admin.html#mcp';
    link.target = '_blank';
    link.rel = 'noopener';
    link.style.cssText = 'display:block;box-sizing:border-box;width:100%;margin-top:10px;padding:11px 12px;'
      + 'border-radius:6px;background:#78e6c8;color:#082a27;text-decoration:none;text-align:center;'
      + 'font:700 15px/1.4 system-ui,sans-serif;cursor:pointer';
    function localize() {
      link.textContent = window.adminText('MCP 管理中心', 'MCP Center') + ' ↗';
      link.title = window.adminText('在新标签页打开搭建与运营管理', 'Open building and administration in a new tab');
    }
    localize();
    window.addEventListener('genesis:locale', localize);
    anchor.before(link);
    return true;
  }
  if (mount()) return;
  const observer = new MutationObserver(() => {
    if (mount()) observer.disconnect();
  });
  observer.observe(document.body, { childList:true });
})();
