// おむすび 会計：計算ルール（ここだけで計算する）
// ルール：単価は税抜で積み上げ → 合計は 税抜合計×1.1 の一の位を切り捨て（途中では切らない）
// フード＝フード税抜×1.1 の円未満切り捨て、ドリンク＝合計−フード（内訳の合計が必ず合計と一致）
// 値引き（税込の円）：合計から引き、フード／ドリンクへ金額の比率で配分。端数は大きい方に寄せる
// 持ち帰り（8%）：rate:8 の品は 税抜×1.08、10%の品と分けてそれぞれ一の位を切り捨てて足す（店主決定 2026-12-21）
//   8%の品がない会計は、これまでと全く同じ計算になる
(function (root) {
  function calcCheck(items, discount) {
    discount = Math.max(0, Math.floor(Number(discount) || 0));
    let exFood = 0, exDrink = 0, ex8 = 0, exFood8 = 0;
    for (const it of items) {
      const v = Math.round(Number(it.price) || 0) * Math.round(Number(it.qty) || 0);
      if (it.cat === 'drink') exDrink += v; else exFood += v;
      if (Number(it.rate) === 8) { ex8 += v; if (it.cat !== 'drink') exFood8 += v; }
    }
    const ex = exFood + exDrink, ex10 = ex - ex8;
    const gross10 = Math.floor((ex10 * 11) / 100) * 10;    // 10%：税抜×1.1 → 一の位切り捨て
    const gross8 = Math.floor((ex8 * 108) / 1000) * 10;    // 8%：税抜×1.08 → 一の位切り捨て
    const gross = gross10 + gross8;
    let food;
    if (exDrink === 0) food = gross;
    else if (exFood === 0) food = 0;
    else food = Math.min(Math.floor(((exFood - exFood8) * 110 + exFood8 * 108) / 100), gross);
    let drink = gross - food;
    const d = Math.min(discount, gross);
    let dFood = 0, dDrink = 0;
    if (d > 0 && gross > 0) {
      if (food >= drink) { dDrink = Math.floor((d * drink) / gross); dFood = d - dDrink; }
      else { dFood = Math.floor((d * food) / gross); dDrink = d - dFood; }
    }
    food -= dFood; drink -= dDrink;
    const total = gross - d;
    // 税率ごとの金額：値引きは10%分と8%分へ金額の比率で配分（端数は大きい方に寄せる）
    let d8 = 0;
    if (d > 0 && gross8 > 0) d8 = gross10 === 0 ? d : (gross10 >= gross8 ? Math.floor((d * gross8) / gross) : d - Math.floor((d * gross10) / gross));
    const total8 = gross8 - d8, total10 = total - total8;
    // 領収書用：税率ごとに 合計×10/110・合計×8/108 の円未満切り捨て。税抜＝合計−消費税
    const tax10 = Math.floor((total10 * 10) / 110), tax8 = Math.floor((total8 * 8) / 108);
    const tax = tax10 + tax8;
    return { exFood, exDrink, ex, ex10, ex8, gross10, gross8, gross, discount: d, total, food, drink, tax, total10, total8, tax10, tax8 };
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

  // 会計1件の消費税。8%の品がある会計は税率ごとの合計を使う
  const taxOf = (total, c) => (c && Number(c.total8) > 0)
    ? Math.floor((Number(c.total10) * 10) / 110) + Math.floor((Number(c.total8) * 8) / 108)
    : Math.floor((Number(total) * 10) / 110);
  const api = { calcCheck, sumDay, bizDate, countCharges, taxOf };
  if (typeof module !== 'undefined') module.exports = api; else root.Calc = api;
})(this);
