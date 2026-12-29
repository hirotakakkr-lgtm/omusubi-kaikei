// 在庫の画面（v0.3.0）／買い物リスト（v0.4.0）／信号一覧（v0.5.0）／最後に数えた日（v0.5.1）／あと何日もつか（v0.5.2）／シートの最終棚卸を読む（v0.5.3）／シートを開く（v0.5.4）
// 今の在庫はシート「おむすび 在庫」の受け口（Apps Script）から読む。
// 炊いた・棚卸し・捨てた は、このスマホの送信待ち（kv: zaikoQueue）に入れてから受け口へ送る。
// 売上の受け箱・送信待ち（outbox）とは別にしてある。在庫の送信が止まっても会計の送信は止まらない。
'use strict';
const Zaiko = (() => {
  const Z = { items: null, at: null, err: '', loading: false, queue: [], ready: false, sending: false, filter: '', view: 'signal', q: '', counted: {}, stale: false, hist: {},
    shop: { off: {}, pin: {}, extra: [] } };
  const PLACE_ORDER = ['リーチイン右', '台下冷蔵庫', '台下冷凍庫', '予備冷凍庫', '作業台下'];
  const placeRank = p => { const i = PLACE_ORDER.findIndex(x => (p || '').startsWith(x)); return i < 0 ? 99 : i; };
  const fmt = n => (Math.round(n * 10) / 10).toLocaleString('ja-JP');

  async function conf() { return { url: (await DB.kv('zaikoUrl')) || '', token: (await DB.kv('zaikoToken')) || '', sheet: (await DB.kv('zaikoSheetUrl')) || '' }; }
  // 在庫シートのURLは Google のスプレッドシートだけ受け付ける
  const okSheet = u => /^https:\/\/docs\.google\.com\/spreadsheets\//.test(u || '');
  async function init() {
    if (Z.ready) return;
    Z.queue = (await DB.kv('zaikoQueue')) || [];
    Z.view = (await DB.kv('zaikoView')) || 'signal';
    Z.counted = (await DB.kv('zaikoCounted')) || {};
    Z.hist = (await DB.kv('zaikoHist')) || {};
    const c = await DB.kv('zaikoCache'); if (c) { Z.items = c.items; Z.at = c.at; }
    Z.shop = Object.assign({ off: {}, pin: {}, extra: [] }, (await DB.kv('shopList')) || {});
    Z.ready = true; badge();
  }
  async function saveQueue() { await DB.kv('zaikoQueue', Z.queue); }
  async function saveShop() { await DB.kv('shopList', Z.shop); }

  // ---- 買い物リスト ----
  // 少ない物（目安以下）は自動でリストに入る。「外す」で外せる（数が戻ったら外したことは忘れる）。
  // もうすぐ少ない物（目安の1.5倍まで）は「＋リスト」で足せる。手で書いた物も足せる。
  const NOT_BUY = n => n.includes('炊飯済み'); // 炊いたご飯は買わない（上の「ご飯」で見る）
  const isLow = i => i.low !== null && i.low !== undefined && i.qty <= i.low;
  const isNear = i => i.low !== null && i.low !== undefined && i.qty > i.low && i.qty <= i.low * 1.5;
  // 信号：red 少ない／yellow もうすぐ／green 足りている／none 目安なし
  const sig = i => i.low === null || i.low === undefined || i.low === '' ? 'none' : isLow(i) ? 'red' : isNear(i) ? 'yellow' : 'green';
  const SIG = [['red', '少ない', '🔴', '少ない'], ['yellow', 'もうすぐ少ない', '🟡', 'もうすぐ'], ['green', '足りている', '🟢', '足りる'], ['none', '目安なし', '⚪', '目安なし']];
  // 最後に数えた日：受け口が countedAt を返せばそれを使い、このスマホで数えた日と新しいほうを出す
  const STALE_DAYS = 7;
  // シート「品目」の「状態（自動）」列の後ろに付く「｜最終棚卸 2026-12-25 19:00」（日本時間）を読む
  function sheetCounted(i) {
    const m = /最終棚卸 (\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/.exec(String(i.status || ''));
    return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00+09:00` : null;
  }
  function countedAt(i) {
    const a = i.countedAt || i.lastCount || sheetCounted(i), b = Z.counted[i.name] || null;
    const ta = a ? new Date(a).getTime() : NaN, tb = b ? new Date(b).getTime() : NaN;
    if (isNaN(ta) && isNaN(tb)) return null;
    return isNaN(ta) ? tb : isNaN(tb) ? ta : Math.max(ta, tb);
  }
  function daysAgo(t) {
    const d0 = new Date(); d0.setHours(0, 0, 0, 0); const d1 = new Date(t); d1.setHours(0, 0, 0, 0);
    return Math.round((d0 - d1) / 86400000);
  }
  const isStale = i => { const t = countedAt(i); return t === null || daysAgo(t) >= STALE_DAYS; };
  function countedLabel(i) {
    const t = countedAt(i);
    if (t === null) return '<span class="zk-c stale">数えた日 未記録</span>';
    const d = daysAgo(t), txt = d <= 0 ? '今日数えた' : d === 1 ? '昨日数えた' : `${d}日前に数えた`;
    return `<span class="zk-c${d >= STALE_DAYS ? ' stale' : ''}">${txt}${d >= STALE_DAYS ? '（そろそろ数える）' : ''}</span>`;
  }
  // あと何日もつか：シートから読んだ数をこのスマホに記録しておき、減った分だけを足して1日あたりの量を出す。
  // 増えた分（仕入れ）は数えない。受け口が perDay（1日に使う量）を返せばそれを使う。
  const HIST_DAYS = 21, MIN_SPAN = 2;
  async function record(items, at) {
    const t = new Date(at || Date.now()).getTime(), cut = t - HIST_DAYS * 86400000;
    for (const i of items) {
      const h = (Z.hist[i.name] || []).filter(e => e[0] >= cut);
      const last = h[h.length - 1];
      if (!last || last[1] !== i.qty) h.push([t, i.qty]);
      Z.hist[i.name] = h;
    }
    for (const n of Object.keys(Z.hist)) if (!items.some(i => i.name === n)) delete Z.hist[n];
    await DB.kv('zaikoHist', Z.hist);
  }
  function perDay(i) {
    if (i.perDay > 0) return Number(i.perDay);
    const h = Z.hist[i.name]; if (!h || h.length < 2) return null;
    const span = (Date.now() - h[0][0]) / 86400000; if (span < MIN_SPAN) return null;
    let used = 0; for (let k = 1; k < h.length; k++) if (h[k][1] < h[k - 1][1]) used += h[k - 1][1] - h[k][1];
    return used > 0 ? used / span : null;
  }
  function daysLeft(i) { const r = perDay(i); return r ? Math.max(0, i.qty) / r : null; }
  function leftLabel(i) {
    const d = daysLeft(i);
    if (d === null) return '<span class="zk-d none">あと何日：記録中</span>';
    const n = Math.floor(d), cls = n <= 2 ? ' red' : n <= 5 ? ' yellow' : '';
    return `<span class="zk-d${cls}">${n < 1 ? '今日でなくなりそう' : `あと約${n > 60 ? '60日以上' : n + '日'}`}（1日 約${fmt(perDay(i))}${esc(i.unit)}）</span>`;
  }
  const ratio = i => i.low > 0 ? i.qty / i.low : (i.qty > 0 ? 9 : 0);
  function shopItems() {
    const items = Z.items || [];
    for (const n of Object.keys(Z.shop.off)) { const it = items.find(i => i.name === n); if (!it || !isLow(it)) delete Z.shop.off[n]; }
    return items.filter(i => !NOT_BUY(i.name) && ((isLow(i) && !Z.shop.off[i.name]) || Z.shop.pin[i.name]));
  }
  function shopText() {
    const list = shopItems();
    const head = `買い物リスト（${Z.at ? '在庫 ' + new Date(Z.at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' 時点' : '在庫 未読込'}）`;
    const lines = list.map(i => { const d = daysLeft(i); return `・${i.name}　いま ${fmt(i.qty)}${i.unit}${i.low !== null && i.low !== undefined ? `（目安 ${fmt(i.low)}${i.unit}）` : ''}${d !== null ? `　あと約${Math.floor(d)}日` : ''}`; });
    for (const x of Z.shop.extra) lines.push(`・${x.name}`);
    return lines.length ? head + '\n' + lines.join('\n') : head + '\n（いま買う物はありません）';
  }
  function badge() {
    const b = document.querySelector('nav.tabs button[data-tab="zaiko"]'); if (!b) return;
    const n = Z.items ? shopItems().length + Z.shop.extra.length : 0;
    b.innerHTML = '在庫' + (n ? ` <span class="zk-badge">${n}</span>` : '');
  }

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
      await record(j.items, j.at);
      for (const r of Z.queue) applyLocal(r); // まだ届いていない分を足して見せる
      await DB.kv('zaikoCache', { items: j.items, at: j.at });
    } catch (e) { Z.err = '読めませんでした：' + (e.message || e); }
    finally { Z.loading = false; badge(); redraw(); }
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
    const { url, token, sheet } = await conf();
    const items = Z.items || [];
    const rice = items.find(i => i.name === '16穀米（炊飯済み）');
    const shop = shopItems(), near = items.filter(i => isNear(i) && !NOT_BUY(i.name) && !Z.shop.pin[i.name]);
    const groups = {};
    for (const [n, it] of items.entries()) { const p = it.place || '置き場所 未確認'; (groups[p] = groups[p] || []).push([n, it]); }
    const places = Object.keys(groups).sort((a, b) => placeRank(a) - placeRank(b) || a.localeCompare(b, 'ja'));
    const f = Z.filter;
    const idx = it => items.indexOf(it);
    const line = ([n, it]) => `<div class="zk-row" data-zkname="${esc(it.name)}"><div class="zk-nm">${esc(it.name)}${it.stock2 ? `<small>ストック：${esc(it.stock2)}</small>` : ''}<small>${countedLabel(it)}</small><small>${leftLabel(it)}</small></div>
      <div class="zk-q${isLow(it) ? ' low' : ''}">${fmt(it.qty)}<small>${esc(it.unit)}</small></div>
      <button class="zk-b" data-zk="count" data-n="${n}">数えた</button></div>`;
    const shopRow = it => `<div class="zk-row"><div class="zk-nm">${esc(it.name)}<small>${esc(it.place || '')}${it.low !== null && it.low !== undefined ? `　目安 ${fmt(it.low)}${esc(it.unit)}` : ''}</small></div>
      <div class="zk-q${isLow(it) ? ' low' : ''}">${fmt(it.qty)}<small>${esc(it.unit)}</small></div>
      <button class="zk-b" data-zk="bought" data-n="${idx(it)}">買った</button><button class="zk-x" data-zk="shopOff" data-name="${esc(it.name)}">外す</button></div>`;
    const set = url && token;
    const bar = it => { const k = sig(it); if (k === 'none') return ''; const w = Math.max(2, Math.min(ratio(it), 2) / 2 * 100); return `<div class="zk-bar"><i class="${k}" style="width:${w}%"></i><b></b></div>`; };
    const sline = ([n, it]) => `<div class="zk-row" data-zkname="${esc(it.name)}"><div class="zk-nm">${esc(it.name)}<small>${esc(it.place || '置き場所 未確認')}${sig(it) !== 'none' ? `　目安 ${fmt(it.low)}${esc(it.unit)}` : ''}</small><small>${countedLabel(it)}</small><small>${leftLabel(it)}</small>${bar(it)}</div>
      <div class="zk-q ${sig(it)}">${fmt(it.qty)}<small>${esc(it.unit)}</small></div>
      <button class="zk-b" data-zk="count" data-n="${n}">数えた</button></div>`;
    const inPlace = ([, it]) => !f || (it.place || '置き場所 未確認') === f;
    const staleN = [...items.entries()].filter(e => inPlace(e) && isStale(e[1])).length;
    const pool = [...items.entries()].filter(e => inPlace(e) && (!Z.stale || isStale(e[1])));
    const cnt = {}; for (const [k] of SIG) cnt[k] = pool.filter(([, it]) => sig(it) === k).length;
    const signalHtml = `<div class="zk-sig">${SIG.map(([k, , e, sl]) => `<div class="${k}"><b>${cnt[k]}</b><span>${e} ${sl}</span></div>`).join('')}</div>` +
      SIG.filter(([k]) => cnt[k]).map(([k, l, e]) => `<div class="card zk-place zk-s-${k}"><h3>${e} ${l}（${cnt[k]}）</h3>${pool.filter(([, it]) => sig(it) === k).sort((a, b) => ratio(a[1]) - ratio(b[1]) || a[1].name.localeCompare(b[1].name, 'ja')).map(sline).join('')}${k === 'none' ? '<div class="note">「少ない目安」が入っていないので、少なくなっても知らせられません。在庫シートの「少ない目安」に数を入れてください。</div>' : ''}</div>`).join('');
    $('#main').innerHTML = `<div class="pad">
      ${!set ? `<div class="card"><h3>はじめに</h3><div class="note">この画面のいちばん下の「在庫の送り先」に、URLと合言葉を入れてください。</div></div>` : ''}
      ${okSheet(sheet) ? `<a class="zk-open" href="${esc(sheet)}" target="_blank" rel="noopener">📄 在庫シートを開く</a>` : ''}
      <div class="zk-sum">
        <div><b class="${shop.length + Z.shop.extra.length ? 'warn' : ''}">${shop.length + Z.shop.extra.length}</b><span>買う物</span></div>
        <div><b>${rice ? fmt(rice.qty) : '—'}</b><span>ご飯 人前</span></div>
        <div><b class="sm">${Z.loading ? '…' : Z.at ? hhmm(Z.at) : '—'}</b><span>読んだ時刻</span></div>
      </div>
      <div class="note" style="margin:0 2px 8px">${Z.queue.length ? `<b style="color:var(--warn)">在庫の未送信 ${Z.queue.length}件</b>` : ''}${Z.err ? (Z.queue.length ? '<br>' : '') + esc(Z.err) : ''}</div>
      <div class="card"><h3>買い物リスト</h3>
        ${shop.map(shopRow).join('')}
        ${Z.shop.extra.map((x, k) => `<div class="zk-row"><div class="zk-nm">${esc(x.name)}<small>手で足した物</small></div><button class="zk-b" data-zk="extraDone" data-k="${k}">買った</button></div>`).join('')}
        ${!shop.length && !Z.shop.extra.length ? `<div class="note">${Z.items ? '今は買う物はありません（「少ない目安」以下になった物が自動で入ります）' : '在庫をまだ読んでいません'}</div>` : ''}
        <div class="zk-add"><input id="zkExtra" placeholder="ほかに買う物（例：ラップ）"><button class="zk-b" data-zk="extraAdd">足す</button></div>
        <div class="zk-2"><button class="secondary" data-zk="shopCopy">コピー</button><button class="secondary" data-zk="shopShare">送る（LINEなど）</button></div>
      </div>
      ${near.length ? `<div class="card"><h3>もうすぐ少ない</h3>${near.map(it => `<div class="zk-row"><div class="zk-nm">${esc(it.name)}<small>目安 ${fmt(it.low)}${esc(it.unit)}</small></div><div class="zk-q">${fmt(it.qty)}<small>${esc(it.unit)}</small></div><button class="zk-b" data-zk="shopPin" data-name="${esc(it.name)}">＋リスト</button></div>`).join('')}</div>` : ''}
      <div class="card"><h3>ご飯</h3>
        <div class="kv"><div class="k">〆のご飯 あと</div><div class="v">${rice ? fmt(rice.qty) + ' 人前' : '—'}</div></div>
        <button class="primary" data-zk="cooked">3合炊いた（＋10人前）</button>
        <div class="note">押すと、炊く前のお米から495gを引いて、炊いたご飯に10人前を足します。</div>
      </div>
      <button class="secondary" data-zk="reload" style="margin:0 0 12px">読み直す</button>
      <input id="zkSearch" class="zk-search" type="search" placeholder="品目をさがす">
      <div class="zk-seg"><button data-zk="view" data-v="signal" class="${Z.view === 'signal' ? 'on' : ''}">信号で見る</button><button data-zk="view" data-v="place" class="${Z.view === 'place' ? 'on' : ''}">置き場所で見る</button></div>
      <button class="zk-stale${Z.stale ? ' on' : ''}" data-zk="stale">${Z.stale ? '✓ ' : ''}${STALE_DAYS}日以上数えていない物だけ（${staleN}件）</button>
      <div class="zk-filter">${['', ...places].map(p => `<button data-zk="filter" data-p="${esc(p)}" class="${p === f ? 'on' : ''}">${p ? esc(p) : 'ぜんぶ'}</button>`).join('')}</div>
      ${Z.view === 'signal' ? signalHtml : places.filter(p => !f || p === f).map(p => `<div class="card zk-place"><h3>${esc(p)}</h3>${groups[p].filter(e => !Z.stale || isStale(e[1])).map(line).join('')}</div>`).join('')}
      <details class="card"${set ? '' : ' open'}><summary><h3 style="display:inline">在庫の送り先（最初に1回だけ設定）</h3></summary>
        <div class="row"><label>URL</label><input type="url" id="zkUrl" value="${esc(url)}" placeholder="https://script.google.com/macros/s/…/exec"></div>
        <div class="row"><label>合言葉</label><input type="password" id="zkToken" value="${esc(token)}"></div>
        <div class="row"><label>シートURL</label><input type="url" id="zkSheet" value="${esc(sheet)}" placeholder="https://docs.google.com/spreadsheets/d/…"></div>
        <button class="secondary" data-zk="saveConf">保存して読み込む</button>
        <div class="note">売上の送信先とは別です。URLと合言葉はこのスマホの中だけに保存されます。</div>
      </details>
    </div>`;
    const sq = $('#zkSearch');
    const apply = () => {
      const q = Z.q || '';
      document.querySelectorAll('.zk-place').forEach(c => {
        let any = false;
        c.querySelectorAll('.zk-row').forEach(r => { const hit = !q || r.dataset.zkname.includes(q); r.style.display = hit ? '' : 'none'; any = any || hit; });
        c.style.display = any ? '' : 'none';
      });
    };
    sq.value = Z.q || '';
    sq.oninput = () => { Z.q = sq.value.trim(); apply(); };
    apply();
    badge();
    load(false);
  }

  function openCount(n, bought) {
    const it = Z.items[n];
    $('#sheet').innerHTML = `<h2>${esc(it.name)} <button class="x" data-close-sheet>閉じる</button></h2>
      <div class="note">${esc(it.place || '置き場所 未確認')}${it.stock2 ? '／ストック：' + esc(it.stock2) : ''}<br>いまの数（アプリ）：${fmt(it.qty)} ${esc(it.unit)}<br>${countedLabel(it)}<br>${leftLabel(it)}</div>
      <div class="row"><label>数えた数</label><input type="number" inputmode="decimal" id="zkQty" step="any" min="0"><span>${esc(it.unit)}</span></div>
      <button class="primary" data-zk="saveCount" data-n="${n}">この数にする（棚卸し）</button>
      <button class="secondary" data-zk="saveWaste" data-n="${n}">この数を捨てた</button>
      <div class="note">${bought ? '買ってきた分も入れて、いまある全部の数を入れてください。目安より多くなればリストから消えます。' : 'ストックの場所にある分も合わせて、全部の数を入れてください。'}</div>`;
    showSheet(true); setTimeout(() => $('#zkQty') && $('#zkQty').focus(), 200);
  }

  async function click(t) {
    const ds = t.dataset, a = ds.zk;
    if (a === 'reload') { await send(); await load(true); return; }
    if (a === 'filter') { Z.filter = ds.p || ''; render(); return; }
    if (a === 'stale') { Z.stale = !Z.stale; render(); return; }
    if (a === 'view') { Z.view = ds.v; await DB.kv('zaikoView', Z.view); render(); return; }
    if (a === 'count') { openCount(Number(ds.n)); return; }
    if (a === 'bought') { openCount(Number(ds.n), true); return; }
    if (a === 'shopOff') { const it = (Z.items || []).find(i => i.name === ds.name); if (Z.shop.pin[ds.name]) delete Z.shop.pin[ds.name]; if (it && isLow(it)) Z.shop.off[ds.name] = true; await saveShop(); render(); return; }
    if (a === 'shopPin') { Z.shop.pin[ds.name] = true; await saveShop(); render(); return; }
    if (a === 'extraAdd') { const v = $('#zkExtra').value.trim(); if (!v) { toast('買う物を書いてください'); return; } Z.shop.extra.push({ name: v }); await saveShop(); render(); return; }
    if (a === 'extraDone') { Z.shop.extra.splice(Number(ds.k), 1); await saveShop(); render(); return; }
    if (a === 'shopCopy') { try { await navigator.clipboard.writeText(shopText()); toast('買い物リストをコピーしました'); } catch (_) { toast('コピーできませんでした'); } return; }
    if (a === 'shopShare') {
      const text = shopText();
      if (navigator.share) { try { await navigator.share({ text }); } catch (_) {} }
      else { try { await navigator.clipboard.writeText(text); toast('送る機能がないのでコピーしました'); } catch (_) { toast('送れませんでした'); } }
      return;
    }
    if (a === 'saveCount' || a === 'saveWaste') {
      const v = $('#zkQty').value.trim(); const q = Number(v);
      if (v === '' || !isFinite(q) || q < 0) { toast('数を入れてください'); return; }
      const it = Z.items[Number(ds.n)];
      showSheet(false);
      if (a === 'saveCount' && Z.shop.pin[it.name]) { delete Z.shop.pin[it.name]; await saveShop(); }
      if (a === 'saveCount') { Z.counted[it.name] = new Date().toISOString(); await DB.kv('zaikoCounted', Z.counted); }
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
      const sh = $('#zkSheet').value.trim();
      if (sh && !okSheet(sh)) { toast('シートURLは https://docs.google.com/spreadsheets/ で始まるものを入れてください'); return; }
      await DB.kv('zaikoSheetUrl', sh);
      Z.at = null; toast('保存しました'); await send(); await load(true); return;
    }
  }

  async function setupFromHash(q) {
    let done = false;
    if (q.get('zu') && q.get('zt')) { await DB.kv('zaikoUrl', q.get('zu')); await DB.kv('zaikoToken', q.get('zt')); done = true; }
    if (okSheet(q.get('zs'))) { await DB.kv('zaikoSheetUrl', q.get('zs')); done = true; }
    return done;
  }

  return { render, click, send, init, setupFromHash, refresh: () => load(false), shopText, badge };
})();
