// おむすび 会計：計算ルール（ここだけで計算する）
// ルール：単価は税抜で積み上げ → 合計は 税抜合計×1.1 の一の位を切り捨て（途中では切らない）
// フード＝フード税抜×1.1 の円未満切り捨て、ドリンク＝合計−フード（内訳の合計が必ず合計と一致）
// 値引き（税込の円）：合計から引き、フード／ドリンクへ金額の比率で配分。端数は大きい方に寄せる
(function (root) {
  function calcCheck(items, discount) {
    discount = Math.max(0, Math.floor(Number(discount) || 0));
    let exFood = 0, exDrink = 0;
    for (const it of items) {
      const v = Math.round(Number(it.price) || 0) * Math.round(Number(it.qty) || 0);
      if (it.cat === 'drink') exDrink += v; else exFood += v;
    }
    const ex = exFood + exDrink;
    const gross = Math.floor((ex * 11) / 100) * 10;        // 税抜合計×1.1 → 一の位切り捨て
    let food;
    if (exDrink === 0) food = gross;
    else if (exFood === 0) food = 0;
    else food = Math.min(Math.floor((exFood * 11) / 10), gross);
    let drink = gross - food;
    const d = Math.min(discount, gross);
    let dFood = 0, dDrink = 0;
    if (d > 0 && gross > 0) {
      if (food >= drink) { dDrink = Math.floor((d * drink) / gross); dFood = d - dDrink; }
      else { dFood = Math.floor((d * food) / gross); dDrink = d - dFood; }
    }
    food -= dFood; drink -= dDrink;
    const total = gross - d;
    // 領収書用：合計（税込）に含まれる消費税（10%）＝合計×10/110 の円未満切り捨て。税抜＝合計−消費税
    const tax = Math.floor((total * 10) / 110);
    return { exFood, exDrink, ex, gross, discount: d, total, food, drink, tax };
  }

  function sumDay(checks) {
    const s = { total: 0, guests: 0, cash: 0, card: 0, emoney: 0, food: 0, drink: 0, count: 0 };
    for (const c of checks) {
      if (c.status === 'void') continue;
      s.total += c.total; s.guests += c.guests; s.cash += c.cash; s.card += c.card;
      s.food += c.food; s.drink += c.drink; s.count++;
    }
    return s;
  }

  // 営業日：朝5時までの会計は前日の営業日
  function bizDate(d) {
    const t = new Date((d ? d.getTime() : Date.now()) - 5 * 3600 * 1000);
    const p = (n) => String(n).padStart(2, '0');
    return `${t.getFullYear()}/${p(t.getMonth() + 1)}/${p(t.getDate())}`;
  }

  // 締めの人数チェック用：チャージの数（取消を除く）。名前が「チャージ」の品と、名前に「コース」が入る品を1つずつ数える
  // （コースはチャージを付けないので、コース1つ＝チャージ1つとして数える。店主決定 2026-12-08）
  function countCharges(checks) {
    let n = 0;
    for (const c of checks) {
      if (c.status === 'void') continue;
      for (const it of c.items || []) {
        const name = String(it.name || '').trim();
        if (name === 'チャージ' || name.includes('コース')) n += Math.round(Number(it.qty) || 0);
      }
    }
    return n;
  }

  const taxOf = total => Math.floor((Number(total) * 10) / 110);
  const api = { calcCheck, sumDay, bizDate, countCharges, taxOf };
  if (typeof module !== 'undefined') module.exports = api; else root.Calc = api;
})(this);
