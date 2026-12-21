// おむすび 会計：本日のメニュー（スプレッドシート「本日のメニュー」を読み込んでボタンにする）
// 決まり（店主決定 2026-12-21／Muse 連絡帳459行目）
//  ・品名・値段はシート「本日のメニュー」が正。価格は税抜。ドリンクは入っていない（料理だけ）
//  ・今日の行がない日は直近の日の行を引き継ぐ（そのとき売り切れは解除）
//  ・E列（売り切れ）に文字があれば売り切れ
//  ・価格が空の行は見出しなのでボタンにしない
//  ・天ぷらの「お野菜（玉ねぎ・しいたけ…）」のように1行で何品もある行は、品ごとにボタンを分ける
//  ・メモの「＋牡蠣 590」などの追加は、別のボタン（トッピング ＋牡蠣）にする
//  ・会計アプリの名前はそのまま使い、違う名前は対応表（menu.js の NAME_MAP）でつなぐ
(function (root) {
  function parseCsv(text) {
    const rows = []; let row = [], f = '', q = false;
    text = String(text || '').replace(/^\uFEFF/, '');
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true;
      else if (c === ',') { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
      else f += c;
    }
    if (f !== '' || row.length) { row.push(f); rows.push(row); }
    return rows;
  }

  const norm = s => String(s || '').replace(/\s+/g, ' ').trim();
  const toPrice = s => { const n = parseInt(String(s || '').replace(/[^\d]/g, ''), 10); return n > 0 ? n : 0; };
  const toDate = s => { const m = String(s || '').match(/(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/); return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : ''; };

  // rows：CSVの行（1行目は見出し）。today：'YYYY-MM-DD'（営業日）
  function buildToday(rows, today, menu, nameMap) {
    nameMap = nameMap || {};
    const data = (rows || []).slice(1).map(r => ({ date: toDate(r[0]), kubun: norm(r[1]), name: norm(r[2]), price: r[3], sold: norm(r[4]), memo: norm(r[5]) }))
      .filter(r => r.date && r.name);
    const dates = [...new Set(data.map(r => r.date))].filter(d => d <= today).sort();
    if (!dates.length) return null;
    const date = dates[dates.length - 1], inherited = date !== today;
    const groups = [], seen = new Set();
    const put = (kubun, name, price, soldOut, sheetName) => {
      const mapped = nameMap[name] || name;
      const key = mapped + '|' + price;
      if (seen.has(key)) return; seen.add(key);
      const m = (menu || []).find(x => x.cat === 'food' && x.name === mapped && x.price === price);
      let g = groups.find(x => x.kubun === kubun); if (!g) groups.push(g = { kubun, items: [] });
      g.items.push({ id: m ? m.id : 'd:' + key, name: mapped, cat: 'food', price, soldOut, sheetName, fixed: !!m });
    };
    for (const r of data.filter(x => x.date === date)) {
      const price = toPrice(r.price);
      const soldOut = !inherited && !!r.sold;
      if (price) {
        const multi = r.kubun.startsWith('天ぷら') && r.name.match(/^(.+?)（(.+・.+)）$/);
        if (multi) {
          for (const part of multi[2].split('・').map(norm).filter(Boolean)) {
            const nm = multi[1] === 'お野菜' ? `天ぷら お野菜（${part}）` : `天ぷら ${part}`;
            put(r.kubun, nm, price, soldOut, r.name);
          }
        } else {
          let nm = r.name;
          if (r.kubun.startsWith('天ぷら') && !nm.includes('天ぷら')) nm = '天ぷら ' + nm;
          if (r.kubun === '刺身' && !/刺身|盛り合わせ/.test(nm)) nm = nm + '（刺身）';
          put(r.kubun, nm, price, soldOut, r.name);
        }
      }
      // メモの追加品（＋牡蠣 590 など）は別のボタン
      const re = /＋\s*([^＋／\d,，\s][^＋／]*?)\s*([\d,]+)\s*(?:円)?(?=$|／|\s)/g; let m;
      while ((m = re.exec(r.memo))) { const p = toPrice(m[2]); if (p) put(r.kubun, 'トッピング ＋' + norm(m[1]), p, soldOut, r.name); }
    }
    return { date, inherited, groups };
  }

  const api = { parseCsv, buildToday, toDate };
  if (typeof module !== 'undefined') module.exports = api; else root.Today = api;
})(this);
