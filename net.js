// Bridge between the game and PeerJS. Star shape: every guest is connected to the host only.
// Finding each other goes through the free PeerJS server, the game data flows directly (WebRTC).
window.EC = (() => {
  const PRE = 'ekip-chameleon-';
  const OPTS = () => window.EC_PEER || { debug: 0, config: { iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'], username: 'peerjs', credential: 'peerjsp' },
  ] } };
  let peer = null, links = new Map(), q = [], hosting = false, timer = 0, run = 0;
  const b64 = u => { let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return btoa(s); };
  const bytes = s => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
  const drop = id => { const l = links.get(id); if (!l) return; links.delete(id); try { l.c.close(); } catch {} q.push(['x', id]); };
  const wire = (c, id) => {
    links.set(id, { c, at: Date.now() });
    c.on('data', d => {
      const l = links.get(id); if (!l || l.c !== c) return;
      l.at = Date.now();
      if (d && d.ping) return;
      const u = d instanceof ArrayBuffer ? new Uint8Array(d) : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : null;
      if (u) q.push(['d', id, b64(u)]);
    });
    const gone = () => { if (links.get(id)?.c === c) drop(id); };
    c.on('close', gone); c.on('error', gone);
  };
  function close() {
    run++; clearInterval(timer);
    links.clear(); q = [];
    if (peer) { const p = peer; peer = null; setTimeout(() => p.destroy(), 150); } // let the last packets out
  }
  addEventListener('pagehide', () => { if (peer) peer.destroy(); }); // tell the others at once
  function start(id) {
    close();
    const mine = run;
    if (!window.Peer) { q.push(['e', 'offline']); return null; }
    const p = peer = id ? new Peer(id, OPTS()) : new Peer(OPTS());
    p.on('error', e => { if (mine === run) q.push(['e', e.type]); });
    // the meeting server may hang up, running games do not depend on it
    p.on('disconnected', () => setTimeout(() => { if (mine === run && !p.destroyed && p.disconnected) try { p.reconnect(); } catch {} }, 2000));
    timer = setInterval(() => {
      for (const [k, l] of links) {
        if (l.c.open) l.c.send({ ping: 1 });
        if (Date.now() - l.at > 20000) drop(k);
      }
    }, 3000);
    return p;
  }
  function host(code) {
    hosting = true;
    const p = start(PRE + code); if (!p) return;
    p.on('open', () => q.push(['h', code]));
    p.on('connection', c => c.on('open', () => {
      if (links.size >= 9) { c.send({ full: 1 }); setTimeout(() => c.close(), 500); return; }
      let id; do id = 2 + Math.floor(Math.random() * 2e9); while (links.has(id));
      wire(c, id); c.send({ id }); q.push(['o', id]);
    }));
  }
  function join(code) {
    hosting = false;
    const p = start(); if (!p) return;
    const mine = run, t = setTimeout(() => { if (mine === run) q.push(['e', 'timeout']); }, 20000);
    p.on('open', () => {
      if (mine !== run || links.size) return;
      const c = p.connect(PRE + code, { reliable: true });
      const first = d => {
        if (d && d.full) { clearTimeout(t); q.push(['e', 'full']); return; }
        if (!d || !d.id) return;
        clearTimeout(t); c.off('data', first); wire(c, 1); q.push(['i', d.id]);
      };
      c.on('data', first);
    });
  }
  return {
    host, join, close, drop,
    // unreliable batches are skipped while the line is congested
    send(id, s, must) { const c = links.get(id)?.c; if (c?.open && (must || (c.dataChannel?.bufferedAmount || 0) < 60000)) c.send(bytes(s)); },
    poll() { if (!q.length) return ''; const r = JSON.stringify(q); q = []; return r; },
    gpu() { try { const g = document.createElement('canvas').getContext('webgl2'), x = g.getExtension('WEBGL_debug_renderer_info'), n = g.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : g.RENDERER); g.getExtension('WEBGL_lose_context')?.loseContext(); return String(n); } catch { return '?'; } },
    room: () => (new URLSearchParams(location.search).get('oda') || '').toUpperCase().slice(0, 8),
    link: code => location.origin + location.pathname + '?oda=' + code,
    copy(t) { navigator.clipboard?.writeText(t).catch(() => prompt('Davet linki', t)) ?? prompt('Davet linki', t); },
  };
})();

// Browsers stop drawing hidden tabs, which would freeze the match for everybody when the host
// switches tabs. A worker keeps ticking then.
(() => {
  const native = window.requestAnimationFrame.bind(window);
  // laptops with two graphics cards: ask for the strong one
  const gc = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (kind, o) { return gc.call(this, kind, /webgl/.test(kind) ? { ...o, powerPreference: 'high-performance' } : o); };
  // refresh rate of the display, taken from the shortest gaps while the page loads
  const gaps = []; let last = 0;
  const see = t => { if (last && t > last) gaps.push(t - last); last = t; if (gaps.length < 90) native(see); };
  native(see);
  EC.hz = () => gaps.length < 20 ? 60 : Math.round(1000 / [...gaps].sort((a, b) => a - b)[gaps.length >> 3]);
  let wait = [];
  const flush = t => { const w = wait; wait = []; for (const f of w) f(t); };
  window.requestAnimationFrame = f => { wait.push(f); if (wait.length === 1) native(flush); return 0; };
  try {
    // the next tick is only asked for once the last frame is done, so slow machines do not pile up work
    const w = new Worker(URL.createObjectURL(new Blob(['onmessage = () => setTimeout(() => postMessage(0), 30)'])));
    const next = () => { if (document.hidden) w.postMessage(0); };
    w.onmessage = () => { if (!document.hidden) return; if (wait.length) flush(performance.now()); next(); };
    document.addEventListener('visibilitychange', next);
  } catch {}
})();

addEventListener('DOMContentLoaded', () => {
  if (matchMedia('(any-pointer: fine)').matches) return;
  const d = document.createElement('div');
  d.style.cssText = 'position:fixed;inset:0;z-index:9;background:#241f33;color:#fbf4e6;display:grid;place-content:center;text-align:center;padding:24px;font:600 20px/1.5 system-ui';
  d.innerHTML = '<p>Ekip Chameleon klavye ve fare ile oynanıyor.<br>Lütfen linki bilgisayarda aç.</p>';
  document.body.append(d);
});
