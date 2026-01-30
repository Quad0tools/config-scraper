// Shared navigation bar for Config Scraper - includes link back to main Clawd State
(function(){
  const current = location.pathname.split('/').pop() || 'index.html';
  const links = [
    { href:'http://localhost:3077/', label:'📋 Clawd State', external: true },
    { href:'/index.html', label:'🔧 Config Scraper', id:'index.html' },
  ];

  const nav = document.createElement('nav');
  nav.id = 'clawd-nav';
  nav.innerHTML = `
    <div class="nav-brand">✨ Clawd Tools</div>
    <div class="nav-links">${links.map(l =>
      `<a href="${l.href}" class="${current===l.id?'active':''}"${l.external?' target="_blank"':''}>${l.label}</a>`
    ).join('')}</div>
  `;

  const style = document.createElement('style');
  style.textContent = `
    #clawd-nav {
      display:flex; align-items:center; justify-content:space-between;
      padding:8px 24px; background:#12141d; border-bottom:1px solid #2a2e3d;
      position:sticky; top:0; z-index:999; font-family:'Inter',sans-serif;
    }
    .nav-brand { font-size:14px; font-weight:600; color:#3b82f6; }
    .nav-links { display:flex; gap:4px; }
    .nav-links a {
      color:#71717a; text-decoration:none; font-size:13px; font-weight:500;
      padding:6px 12px; border-radius:6px; transition:all 0.15s;
    }
    .nav-links a:hover { color:#e4e4e7; background:#1a1d27; }
    .nav-links a.active { color:#3b82f6; background:rgba(59,130,246,0.1); }
    @media(max-width:600px) {
      #clawd-nav { flex-direction:column; gap:6px; padding:8px 12px; }
      .nav-links { flex-wrap:wrap; }
    }
  `;

  document.head.appendChild(style);
  document.body.prepend(nav);
})();
