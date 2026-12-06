(() => {
  function mount() {
    if (document.getElementById('mark-pridachin-watermark')) return;
    const mark = document.createElement('div');
    mark.id = 'mark-pridachin-watermark';
    mark.textContent = 'Made by Mark Pridachin';
    mark.style.cssText = 'position:fixed;left:50%;bottom:max(8px,env(safe-area-inset-bottom));transform:translateX(-50%);z-index:2147483647;font:500 11px/1.3 system-ui,sans-serif;letter-spacing:.04em;color:rgba(255,255,255,.65);text-shadow:0 1px 4px #000,0 0 8px #000;pointer-events:none;user-select:none;white-space:nowrap;';
    document.body.appendChild(mark);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, {once:true});
  else mount();
})();
