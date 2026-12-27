// 在庫の画面（v0.3.0）
// 今の在庫はシート「おむすび 在庫」の受け口（Apps Script）から読む。
// 炊いた・棚卸し・捨てた は、このスマホの送信待ち（kv: zaikoQueue）に入れてから受け口へ送る。
// 売上の受け箱・送信待ち（outbox）とは別にしてある。在庫の送信が止まっても会計の送信は止まらない。
'use strict';
const Zaiko = (() => {
  const Z = { items: null, at: null, err: '', loading: false, queue: [], ready: false, sending: false, filter: '' };
  const PLACE_ORDER = ['リーチイン右', '台下冷蔵庫', '台下冷凍庫', '予備冷凍庫', '作業台下'];
  const placeRank = p => { const i = PLACE_ORDER.findIndex(x => (p || '').startsWith(x)); return i < 0 ? 99 : i; };
  const fmt = n => (Math.round(n * 10) / 10).toLocaleString('ja-JP');

  async function conf() { return { url: (await DB.kv('zaikoUrl')) || '', token: (await DB.kv('zaikoToken')) || '' }; }
  async function init() {
    if (Z.ready) return;
    Z.queue = (await DB.kv('zaikoQueue')) || [];
    const c = await DB.kv('zaikoCache'); if (c) { Z.items = c.items; Z.at = c.at; }
    Z.ready = true;
  }
  async function saveQueue() { await DB.kv('zaikoQueue', Z.queue); }

  // 送る前に、画面の数だけ先に動かしておく（送れたら読み直して本当の数にする）
  function applyLocal(rec) {
    if (!Z.items) return;
    const f = n => Z.items.find(i => i.name === n);
    if (rec.type === 'cooked') {
      const raw = f('16穀米（未炊飯）'), ck = f('16穀米（炊飯済み）');
      if (raw) raw.qty -= 495 * rec.times; if (ck) ck.qty += 10 * rec.times;
    } else { const it = f(rec.name); if (!it) return;
      if (rec.type === 'count') it.qty = rec.qty; else if (rec.type === 'waste') it.qty -= Math.abs(rec.qty); else it.qty += Math.abs(rec.qty); }
  }
  async function enqueue(rec) {
    rec.key = 'inv:' + uid(); rec.at = new Date().toISOString();
    Z.queue.push(rec); await saveQueue(); applyLocal(rec); send();
  }

  async function load(force) {
    const { url, token } = await conf();
    if (!url || !token || Z.loading) return;
    if (!force && Z.at && Date.now() - new Date(Z.at).getTime() < 60 * 1000) return;
    if (!navigator.onLine) { Z.err = '電波なし（前に読んだ数を出しています）'; return; }
    Z.loading = true; redraw();
    try {
      const res = await fetch(url + (url.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token) + '&_=' + Date.now(), { cache: 'no-store' });
      const j = await res.json();
      if (!j.ok) throw new Error(j.error || '受け口がエラーを返しました');
      Z.items = j.items; Z.at = j.at; Z.err = '';
      for (const r of Z.queue) applyLocal(r); // まだ届いていない分を足して見せる
      await DB.kv('zaikoCache', { items: j.items, at: j.at });
    } catch (e) { Z.err = '読めませんでした：' + (e.message || e); }
    finally { Z.loading = false; redraw(); }
  }

  async function send() {
    if (Z.sending || !Z.queue.length) { redraw(); return; }
    const { url, token } = await conf();
    if (!url || !token) { Z.err = '在庫の送り先が未設定（下の「在庫の送り先」）'; redraw(); return; }
    if (!navigator.onLine) { Z.err = '電波なし（つながったら送ります）'; redraw(); return; }
    Z.sending = true;
    try {
      const batch = Z.queue.slice(0, 20);
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ token, items: batch }) });
      const j = await res.json();
      if (!j.ok) throw new Error(j.error || '受け口がエラーを返しました');
      const got = new Set(j.accepted || []);
      Z.queue = Z.queue.filter(r => !got.has(r.key)); await saveQueue();
      Z.err = '';
    } catch (e) { Z.err = '送れませんでした：' + (e.message || e) + '（あとで自動で送ります）'; }
    finally { Z.sending = false; }
    if (Z.queue.length && !Z.err) return send();
    await load(true);
  }

  function redraw() { if (S.tab === 'zaiko' && !$('#sheet').classList.contains('show')) render(); }

  async function render() {
    await init();
    const { url, token } = await conf();
    const items = Z.items || [];
    const low = items.filter(i => i.low !== null && i.qty <= i.low);
    const rice = items.find(i => i.name === '16穀米（炊飯済み）');
    const groups = {};
    for (const [n, it] of items.entries()) { const p = it.place || '置き場所 未確認'; (groups[p] = groups[p] || []).push([n, it]); }
    const places = Object.keys(groups).sort((a, b) => placeRank(a) - placeRank(b) || a.localeCompare(b, 'ja'));
    const f = Z.filter;
    const line = ([n, it]) => `<div class="zk-row"><div class="zk-nm">${esc(it.name)}${it.stock2 ? `<small>ストック：${esc(it.stock2)}</small>` : ''}</div>
      <div class="zk-q${it.low !== null && it.qty <= it.low ? ' low' : ''}">${fmt(it.qty)}<small>${esc(it.unit)}</small></div>
      <button class="zk-b" data-zk="count" data-n="${n}">数えた</button></div>`;
    $('#main').innerHTML = `<div class="pad">
      ${!url || !token ? `<div class="card"><h3>はじめに</h3><div class="note">この画面のいちばん下の「在庫の送り先」に、URLと合言葉を入れてください。</div></div>` : ''}
      <div class="card"><h3>ご飯</h3>
        <div class="kv"><div class="k">〆のご飯 あと</div><div class="v">${rice ? fmt(rice.qty) + ' 人前' : '—'}</div></div>
        <button class="primary" data-zk="cooked">3合炊いた（＋10人前）</button>
        <div class="note">押すと、炊く前のお米から495gを引いて、炊いたご飯に10人前を足します。</div>
      </div>
      <div class="card"><h3>少ない物 ${low.length ? `（${low.length}）` : ''}</h3>
        ${low.length ? low.map(i => `<div class="zk-row"><div class="zk-nm">${esc(i.name)}<small>${esc(i.place)}</small></div><div class="zk-q low">${fmt(i.qty)}<small>${esc(i.unit)}</small></div></div>`).join('') : '<div class="note">今はありません（「少ない目安」が入っている品目だけ見ています）</div>'}
      </div>
      <div class="note" style="margin:0 2px 8px">${Z.loading ? '読み込み中…' : Z.at ? '最後に読んだ時刻：' + hhmm(Z.at) : 'まだ読んでいません'}${Z.queue.length ? `／<b style="color:var(--warn)">在庫の未送信 ${Z.queue.length}件</b>` : ''}${Z.err ? '<br>' + esc(Z.err) : ''}</div>
      <button class="secondary" data-zk="reload" style="margin:0 0 12px">読み直す</button>
      <div class="zk-filter">${['', ...places].map(p => `<button data-zk="filter" data-p="${esc(p)}" class="${p === f ? 'on' : ''}">${p ? esc(p) : 'ぜんぶ'}</button>`).join('')}</div>
      ${places.filter(p => !f || p === f).map(p => `<div class="card"><h3>${esc(p)}</h3>${groups[p].map(line).join('')}</div>`).join('')}
      <div class="card"><h3>在庫の送り先（最初に1回だけ設定）</h3>
        <div class="row"><label>URL</label><input type="url" id="zkUrl" value="${esc(url)}" placeholder="https://script.google.com/macros/s/…/exec"></div>
        <div class="row"><label>合言葉</label><input type="password" id="zkToken" value="${esc(token)}"></div>
        <button class="secondary" data-zk="saveConf">保存して読み込む</button>
        <div class="note">売上の送信先とは別です。URLと合言葉はこのスマホの中だけに保存されます。</div>
      </div>
    </div>`;
    load(false);
  }

  function openCount(n) {
    const it = Z.items[n];
    $('#sheet').innerHTML = `<h2>${esc(it.name)} <button class="x" data-close-sheet>閉じる</button></h2>
      <div class="note">${esc(it.place || '置き場所 未確認')}${it.stock2 ? '／ストック：' + esc(it.stock2) : ''}<br>いまの数（アプリ）：${fmt(it.qty)} ${esc(it.unit)}</div>
      <div class="row"><label>数えた数</label><input type="number" inputmode="decimal" id="zkQty" step="any" min="0"><span>${esc(it.unit)}</span></div>
      <button class="primary" data-zk="saveCount" data-n="${n}">この数にする（棚卸し）</button>
      <button class="secondary" data-zk="saveWaste" data-n="${n}">この数を捨てた</button>
      <div class="note">ストックの場所にある分も合わせて、全部の数を入れてください。</div>`;
    showSheet(true); setTimeout(() => $('#zkQty') && $('#zkQty').focus(), 200);
  }

  async function click(t) {
    const ds = t.dataset, a = ds.zk;
    if (a === 'reload') { await send(); await load(true); return; }
    if (a === 'filter') { Z.filter = ds.p || ''; render(); return; }
    if (a === 'count') { openCount(Number(ds.n)); return; }
    if (a === 'saveCount' || a === 'saveWaste') {
      const v = $('#zkQty').value.trim(); const q = Number(v);
      if (v === '' || !isFinite(q) || q < 0) { toast('数を入れてください'); return; }
      const it = Z.items[Number(ds.n)];
      showSheet(false);
      await enqueue({ type: a === 'saveCount' ? 'count' : 'waste', name: it.name, qty: q });
      toast(a === 'saveCount' ? `${it.name} を ${fmt(q)}${it.unit} にしました` : `${it.name} を ${fmt(q)}${it.unit} 減らしました`);
      render(); return;
    }
    if (a === 'cooked') {
      $('#sheet').innerHTML = `<h2>3合炊いた <button class="x" data-close-sheet>閉じる</button></h2>
        <div class="note">炊く前のお米 −495g、炊いたご飯 ＋10人前 にします。</div>
        <button class="primary" data-zk="cookedOk">はい、炊きました</button>`;
      showSheet(true); return;
    }
    if (a === 'cookedOk') { showSheet(false); await enqueue({ type: 'cooked', times: 1 }); toast('炊いたご飯を＋10人前にしました'); render(); return; }
    if (a === 'saveConf') {
      await DB.kv('zaikoUrl', $('#zkUrl').value.trim()); await DB.kv('zaikoToken', $('#zkToken').value.trim());
      Z.at = null; toast('保存しました'); await send(); await load(true); return;
    }
  }

  async function setupFromHash(q) { if (q.get('zu') && q.get('zt')) { await DB.kv('zaikoUrl', q.get('zu')); await DB.kv('zaikoToken', q.get('zt')); return true; } return false; }

  return { render, click, send, init, setupFromHash };
})();
