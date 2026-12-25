// 馬券収支新聞 — 動きのファイル
// 記録は GitHub の非公開リポジトリにある bets.json に保存します。
{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num = n => Math.round(n).toLocaleString('ja-JP');
const yen = n => num(n) + '円';
// 収支の書き方：勝ちは「+1,200円」、負けは「寄付 3,210円」
const pm = n => n > 0 ? '+' + yen(n) : n < 0 ? '寄付 ' + yen(-n) : '±0円';
// 大きな数字用：「寄付」の文字だけ小さくして、金額は大きいまま
const pmHtml = n => n < 0 ? `<small class="kifu">寄付</small>${esc(yen(-n))}` : esc(pm(n));
const cls = n => n > 0 ? 'pos' : n < 0 ? 'neg' : '';
const pct = r => r == null ? '—' : (r * 100).toFixed(1) + '%';
const COURSES = ['札幌','函館','福島','新潟','東京','中山','中京','京都','阪神','小倉'];
const TYPES = ['単勝','複勝','枠連','馬連','ワイド','馬単','3連複','3連単','WIN5'];
const FILE = 'bets.json', PFILE = 'predictions.json'; // 馬券と予想は別のファイル

// ---------- 端末に覚えておくもの ----------
const store = {
  get(k){ try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v){ try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k){ try { localStorage.removeItem(k); } catch {} }
};
let cfg = store.get('keiba.cfg') || { repo: 'kodama708/keiba-data', token: '' };
// base：GitHub にある記録の控え。bets・preds：それに、まだ送っていない分を当てたもの（画面に出すのはこちら）
const base = { bets: (store.get('keiba.cache') || {}).bets || [], predictions: (store.get('keiba.pcache') || {}).predictions || [] };
let bets = base.bets, preds = base.predictions;

// ---------- GitHub とのやりとり ----------
const b64enc = str => { const b = new TextEncoder().encode(str); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); };
const b64dec = b64 => { const s = atob(b64.replace(/\n/g, '')); const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return new TextDecoder().decode(b); };
const gh = (path, opt = {}) => fetch(`https://api.github.com/repos/${cfg.repo}${path}`, {
  cache: 'no-store', signal: AbortSignal.timeout ? AbortSignal.timeout(opt.method === 'PUT' ? 30000 : 15000) : undefined, ...opt,
  headers: { Authorization: `Bearer ${cfg.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opt.headers || {}) }
});
const api = (path, opt) => gh('/contents/' + path, opt);
const BADKEY = 'トークンが正しくないか、権限が足りません。設定を見直してください。';
// 「記録が0件」とみなすのは、ファイルが本当にまだないときだけ。読めなかったときは必ず止める（0件と思い込むと、次の保存で全部を上書きしてしまうため）
async function fetchData(file = FILE, key = 'bets'){
  const r = await api(file + '?t=' + Date.now());
  if (r.status === 404){
    // 許可のないトークンにも 404 が返るので、置き場所を開けるかで見分ける
    if ((await gh('')).ok) return { data: { [key]: [] }, sha: null };
    throw new Error(BADKEY);
  }
  if (r.status === 401 || r.status === 403) throw new Error(BADKEY);
  if (!r.ok) throw new Error('読み込みに失敗しました（' + r.status + '）');
  const j = await r.json();
  let b64 = j.content;
  if (!b64 && j.size !== 0){ // 1MB を超えると中身が空で返るので、別の読み方（100MB まで）で取る
    const q = await gh('/git/blobs/' + j.sha);
    if (!q.ok) throw new Error('読み込みに失敗しました（' + q.status + '）');
    b64 = (await q.json()).content;
  }
  let data; try { data = JSON.parse(b64dec(b64 || '')); } catch {}
  if (!Array.isArray(data?.[key])) throw new Error(`記録のファイル（${file}）を読めませんでした。上書きしないように止めています。`);
  return { data, sha: j.sha };
}

// ---------- まだ送っていない分（12/25） ----------
// 書いた・直した・消したことを、まずこの端末に控えてから送る。電波がなくても書けて、送る途中で閉じても消えないようにするため
// 1件の形：key 見分ける番号・k 'bets'か'predictions'・t することの種類（DO の名前）・id 記録の番号・v 中身・msg 変更の説明
const PEND = 'keiba.pending';
let pend = store.get(PEND) || [];
const FILES = { bets: FILE, predictions: PFILE };
const DO = {
  add: (l, o) => l.some(x => x.id === o.id) ? l : l.concat(o.v), // もう届いていたら足さない（返事だけ途切れたとき、二重にしないため）
  edit: (l, o) => l.map(x => x.id === o.id ? { ...x, ...o.v } : x), // 変えた項目だけ。ほかの項目は、ほかの端末や Claude が書いたものを残す
  del: (l, o) => l.filter(x => x.id !== o.id),
  // 予想を直す：馬番が変わっていない馬の結果は残す
  marks: (l, o) => l.map(x => x.id === o.id ? { ...x, ...o.v, marks: withRes(o.marks, x.marks) } : x),
  result: (l, o) => l.map(x => x.id === o.id ? { ...x, ...o.v, marks: x.marks.map(m => { const r = o.marks.find(y => y.no === m.no); return r ? { ...m, finish: r.finish, ninki: r.ninki } : m; }) } : x)
};
const withRes = (used, old) => used.map(m => { const o = (old || []).find(x => x.no === m.no); return { ...m, finish: o?.finish ?? null, ninki: o?.ninki ?? null }; });
const replay = (list, ops) => ops.reduce((l, o) => DO[o.t](l, o), list);
const unsent = k => new Set(pend.filter(o => o.k === k && o.t !== 'del').map(o => o.id));
// 前の値と違う項目だけを取り出す
const changed = (old, rec) => Object.fromEntries(Object.entries(rec).filter(([k, v]) => JSON.stringify(v ?? null) !== JSON.stringify(old[k] ?? null)));
function derive(){ bets = replay(base.bets, pend.filter(o => o.k === 'bets')); preds = replay(base.predictions, pend.filter(o => o.k === 'predictions')); renderAll(); }
function keepPend(){
  if (store.set(PEND, pend)) return true;
  store.del('keiba.cache'); // 端末がいっぱいなら、GitHub から取り直せる控えのほうを消して場所を空ける
  return store.set(PEND, pend);
}
function setBase(k, list){ base[k] = list; store.set(k === 'bets' ? 'keiba.cache' : 'keiba.pcache', { [k]: list, at: Date.now() }); }
// 画面から書くときは、必ずここを通る
function change(k, t, id, more, msg){
  const op = { key: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), k, t, id, ...more, msg };
  pend.push(op);
  if (!keepPend()){ pend = pend.filter(o => o !== op); throw new Error('この端末がいっぱいで、控えられませんでした。空き容量を確かめてください。'); }
  derive(); sync();
}
// 1つのファイルを最新にする。送っていない分があれば、最新の記録に当ててまとめて送る
async function syncFile(k){
  for (let attempt = 0; attempt < 3; attempt++){
    const { data, sha } = await fetchData(FILES[k], k), ops = pend.filter(o => o.k === k), was = data[k];
    if (ops.length){
      const gone = ops.filter(o => o.t !== 'add' && o.t !== 'del' && !replay(was, ops.slice(0, ops.indexOf(o))).some(x => x.id === o.id)).length;
      data[k] = replay(was, ops);
      if (data[k].length < was.length - ops.filter(o => o.t === 'del').length) throw new Error('記録がまとめて減ってしまうので、保存を止めました。');
      if (JSON.stringify(data[k]) !== JSON.stringify(was)){
        const r = await api(FILES[k], { method: 'PUT', body: JSON.stringify({ message: ops.map(o => o.msg).join('\n'), content: b64enc(JSON.stringify(data, null, 1) + '\n'), ...(sha ? { sha } : {}) }) });
        if (r.status === 409 || r.status === 422) continue; // 同時に書き換えがあった。最新を読み直してもう一度
        if (r.status === 401 || r.status === 403 || r.status === 404) throw new Error(BADKEY);
        if (!r.ok) throw new Error('保存に失敗しました（' + r.status + '）');
      }
      const sent = new Set(ops.map(o => o.key)); pend = pend.filter(o => !sent.has(o.key)); keepPend();
      if (gone) toast('直した記録は、ほかで消されていました');
    }
    setBase(k, data[k]); return;
  }
  throw new Error('同時に書き換えがあり、まだ送れていません。');
}
let syncing = false, again = false, retry;
async function sync(){
  const st = $('status');
  if (!cfg.token){ st.hidden = false; st.innerHTML = '記録とつなぐには、<a href="#settings">設定</a>でトークンを入れてください。'; return; }
  if (syncing){ again = true; return; }
  syncing = true; clearTimeout(retry); let err = null;
  for (const k of ['bets', 'predictions']){ try { await syncFile(k); } catch (e){ err = err || e; if (offline(e)) break; } }
  syncing = false; derive();
  const n = pend.length, tail = n ? `まだ送っていない${n}件は、この端末に控えてあります。` : '';
  st.hidden = !err;
  if (err) st.textContent = offline(err) ? (n ? `電波がないようです。${tail}つながったら自動で送ります。` : 'オフラインです。前回の記録を表示しています。') : err.message + tail;
  if (again){ again = false; return sync(); }
  if (n) retry = setTimeout(sync, 30000);
}
const offline = e => e instanceof TypeError || e.name === 'AbortError' || e.name === 'TimeoutError';

// ---------- 集計 ----------
const stats = arr => {
  const s = arr.filter(b => b.payout != null);
  const stake = s.reduce((a, b) => a + (+b.stake || 0), 0), pay = s.reduce((a, b) => a + (+b.payout || 0), 0);
  const hits = s.filter(b => +b.payout > 0).length;
  return { n: s.length, stake, pay, profit: pay - stake, roi: stake ? pay / stake : null, hit: s.length ? hits / s.length : null, pending: arr.length - s.length };
};
const sortBets = a => a.slice().sort((x, y) => String(y.date).localeCompare(String(x.date)) || (+y.raceNo || 0) - (+x.raceNo || 0) || String(y.createdAt || '').localeCompare(String(x.createdAt || '')));
const fmtDate = d => { const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})/); if (!m) return esc(d); const w = '日月火水木金土'[new Date(+m[1], +m[2] - 1, +m[3]).getDay()]; return `${+m[2]}/${+m[3]}(${w})`; };
const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

// ---------- 表示 ----------
// 1レース分の馬券を、レースごとの塊にまとめる（並びは sortBets 済みの前提）
function groupRaces(arr){
  const out = [], idx = {};
  arr.forEach(b => { const k = `${b.date}|${b.course}|${b.raceNo}`; if (!(k in idx)){ idx[k] = out.length; out.push({ b, list: [] }); } out[idx[k]].list.push(b); });
  return out;
}
const sumText = list => { const s = stats(list); return `${list.length}点・${s.n ? pm(s.profit) : '未確定'}`; };
const sumCls = list => { const s = stats(list); return s.n ? cls(s.profit) : ''; };
// 馬券1点＝2行（1行目：的中印・券種・買い目・収支／2行目：人気・オッズと購入→払戻）
let unsentB = new Set(), unsentY = new Set();
function betLine(b){
  const done = b.payout != null, hit = done && +b.payout > 0, p = done ? (+b.payout) - (+b.stake || 0) : 0;
  const pop = b.ninki != null ? esc(b.ninki) + '番人気' : '', odds = b.odds != null ? esc(b.odds) + '倍' : '';
  const po = [pop, odds].filter(Boolean).join('・');
  return `<div class="bet click ${hit ? 'hit' : ''}" data-id="${esc(b.id)}" tabindex="0" role="button">
    <div class="l1"><span class="stamp">${hit ? '的中' : ''}</span><span class="mark">${esc(b.type)}</span><span class="sel">${esc(b.selection)}</span><b class="pf ${done ? cls(p) : ''}">${done ? esc(pm(p)) : '<span class="pend">未確定</span>'}</b></div>
    <div class="l2">${unsentB.has(b.id) ? '<span class="unsent">未送信</span>' : ''}${po ? po + '　' : ''}${yen(+b.stake || 0)} → ${done ? yen(+b.payout) : '未確定'}</div></div>`;
}
function raceBlock({ b, list }){
  return `<div class="rblock"><div class="rhead"><span class="rname"><span class="rdate">${fmtDate(b.date)}</span><b>${esc(b.course)}${b.raceNo ? esc(b.raceNo) + 'R' : ''}</b>${b.raceName ? `<small>${esc(b.raceName)}</small>` : ''}</span><span class="rsum ${sumCls(list)}">${esc(sumText(list))}</span></div>${list.map(betLine).join('')}</div>`;
}
function betRows(arr){
  if (!arr.length) return '<div class="empty"><p>該当する馬券はありません。</p></div>';
  return `<div class="races">${groupRaces(arr).map(raceBlock).join('')}</div>`;
}
// 週の数え方：その月の何回目の開催週か。火〜月を1週とし、その週の日曜日がある月の「第◯週」とする（祝日の月曜開催は前の土日と同じ週）
function weekOf(dateStr){
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})/); if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]), w = d.getDay();
  const sun = new Date(d); sun.setDate(d.getDate() + (w === 0 ? 0 : w === 1 ? -1 : 7 - w));
  return { y: sun.getFullYear(), mo: sun.getMonth() + 1, wk: Math.ceil(sun.getDate() / 7) };
}
const openGroups = new Set(); let openInit = false;
function foldTree(arr, openAll){
  if (!arr.length) return '<div class="empty"><p>該当する馬券はありません。</p></div>';
  const tree = [];
  arr.forEach(b => { const k = weekOf(b.date) || { y: 0, mo: 0, wk: 0 };
    let Y = tree.find(t => t.y === k.y); if (!Y) tree.push(Y = { y: k.y, months: [], list: [] });
    let M = Y.months.find(t => t.mo === k.mo); if (!M) Y.months.push(M = { mo: k.mo, weeks: [], list: [] });
    let W = M.weeks.find(t => t.wk === k.wk); if (!W) M.weeks.push(W = { wk: k.wk, list: [] });
    Y.list.push(b); M.list.push(b); W.list.push(b); });
  if (!openInit && tree.length){ const Y = tree[0], M = Y.months[0], W = M.weeks[0]; openGroups.add(`${Y.y}`); openGroups.add(`${Y.y}-${M.mo}`); openGroups.add(`${Y.y}-${M.mo}-${W.wk}`); openInit = true; }
  const det = (key, cl, title, list, inner) => `<details class="fold ${cl}" data-k="${key}"${openAll || openGroups.has(key) ? ' open' : ''}><summary><span class="ft">${title}</span><span class="fs ${sumCls(list)}">${esc(sumText(list))}</span></summary><div class="fbody">${inner}</div></details>`;
  const range = list => { const ds = [...new Set(list.map(b => b.date))].sort(); if (ds.length < 2) return fmtDate(ds[0]); const e = ds[ds.length - 1], same = e.slice(0, 7) === ds[0].slice(0, 7); return `${fmtDate(ds[0])}〜${same ? fmtDate(e).replace(/^\d+\//, '') : fmtDate(e)}`; };
  return tree.map(Y => det(`${Y.y}`, 'fy', Y.y ? `${Y.y}年` : '日付なし', Y.list,
    Y.months.map(M => det(`${Y.y}-${M.mo}`, 'fm', `${M.mo}月`, M.list,
      M.weeks.map(W => det(`${Y.y}-${M.mo}-${W.wk}`, 'fw', `第${W.wk}週<small>${range(W.list)}</small>`, W.list, betRows(W.list))).join(''))).join(''))).join('');
}
const emptyAll = () => `<div class="empty"><p>まだ記録がありません。</p><p><a href="#add">入力</a>から記録するか、Claude に話しかけてください。</p></div>`;

function renderHome(){
  const ym = today().slice(0, 7);
  const all = stats(bets), m = stats(bets.filter(b => String(b.date).startsWith(ym)));
  $('h-total').innerHTML = all.n ? pmHtml(all.profit) : '—';
  $('h-total').className = 'val ' + cls(all.profit);
  $('h-totalsub').textContent = all.n ? `購入 ${yen(all.stake)}／払戻 ${yen(all.pay)}` : '記録がまだありません';
  $('h-kpis').innerHTML = [
    ['今月の収支', m.n ? pmHtml(m.profit) : '—', cls(m.profit), true],
    ['通算回収率', pct(all.roi), all.roi >= 1 ? 'pos' : ''],
    ['通算的中率', pct(all.hit), ''],
    ['馬券の数', all.n + '点' + (all.pending ? `（未確定${all.pending}）` : ''), '']
  ].map(([l, v, c, html]) => `<div><span>${l}</span><b class="${c}">${html ? v : esc(v)}</b></div>`).join('');
  $('h-recent').innerHTML = bets.length ? betRows(sortBets(bets).slice(0, 5)) : emptyAll();
  drawChart();
}

const svg = $('chart');
const RANGES = ['1m', '3m', '1y', 'all'];
function chartRange(){ const r = store.get('keiba.range'); return RANGES.includes(r) ? r : 'all'; }
function rangeStart(r){
  if (r === 'all') return '';
  const d = new Date(); d.setMonth(d.getMonth() - (r === '1m' ? 1 : r === '3m' ? 3 : 12)); d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
$('rng').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; store.set('keiba.range', b.dataset.r); drawChart(); });
function drawChart(){
  const W = svg.clientWidth, H = svg.clientHeight; if (!W || !H) return;
  // 表示する範囲（12/21）：選んだ範囲の初日を0円として、その期間の収支を描く
  const rk = chartRange(), from = rangeStart(rk);
  document.querySelectorAll('#rng button').forEach(b => b.setAttribute('aria-pressed', b.dataset.r === rk));
  const byDay = {}; bets.filter(b => b.payout != null && (!from || String(b.date) >= from)).forEach(b => { byDay[b.date] = (byDay[b.date] || 0) + (+b.payout) - (+b.stake || 0); });
  const days = Object.keys(byDay).sort(); let c = 0; const pts = days.map(d => ({ d, v: c += byDay[d] }));
  if (!pts.length){ svg.innerHTML = `<text x="${W/2}" y="${H/2}" text-anchor="middle" fill="currentColor" opacity=".6" font-size="14">${from ? 'この期間の確定した馬券はまだありません' : '記録がたまると、ここに推移が描かれます'}</text>`; $('chartcap').textContent = ''; return; }
  const series = [{ d: '', v: 0 }, ...pts], small = W < 520;
  // 12/21 見た目を直した：細い直線・点は最後だけ・0円より上は薄い赤／下は薄い灰色で塗る・横線は0円だけ
  const pl = small ? 6 : 104, pr = small ? 6 : 16, pt = 26, pb = 22;
  const vs = series.map(p => p.v), lo = Math.min(0, ...vs), hi = Math.max(0, ...vs), span = (hi - lo) || 1;
  const x = i => pl + (W - pl - pr) * (series.length === 1 ? 0 : i / (series.length - 1));
  const y = v => pt + (H - pt - pb) * (1 - (v - lo) / span);
  const line = series.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const y0 = y(0), area = `${line}L${x(series.length - 1).toFixed(1)},${y0}L${x(0).toFixed(1)},${y0}Z`;
  const last = series[series.length - 1], col = last.v >= 0 ? 'var(--red)' : 'var(--ink)';
  const lx = x(series.length - 1), ly = y(last.v);
  const tick = v => small ? '' : `<text x="${pl - 8}" y="${y(v) + 4}" text-anchor="end" font-size="12" fill="currentColor" opacity=".7">${esc(pm(v))}</text>`;
  svg.innerHTML = `<defs>
    <clipPath id="cUp"><rect x="0" y="0" width="${W}" height="${y0}"/></clipPath>
    <clipPath id="cDn"><rect x="0" y="${y0}" width="${W}" height="${H - y0}"/></clipPath></defs>
  <path d="${area}" fill="var(--red)" opacity=".13" clip-path="url(#cUp)"/>
  <path d="${area}" fill="currentColor" opacity=".10" clip-path="url(#cDn)"/>
  <line x1="${pl}" x2="${W - pr}" y1="${y0}" y2="${y0}" stroke="currentColor" stroke-width="1" opacity=".55"/>
  ${tick(0)}${hi > 0 ? tick(hi) : ''}${lo < 0 ? tick(lo) : ''}
  <path class="line" d="${line}" fill="none" stroke="${col}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
  <circle cx="${lx}" cy="${ly}" r="4" fill="${col}"/>
  <text x="${Math.min(lx, W - pr)}" y="${Math.max(ly - 10, 14)}" text-anchor="end" font-size="15" font-weight="700" fill="${col}" font-family="Shippori Mincho B1, serif">${esc(pm(last.v))}</text>
  <text x="${pl}" y="${H - 4}" font-size="12" fill="currentColor" opacity=".6">${fmtDate(pts[0].d)}</text>
  ${pts.length > 1 ? `<text x="${W - pr}" y="${H - 4}" font-size="12" fill="currentColor" opacity=".6" text-anchor="end">${fmtDate(pts[pts.length - 1].d)}</text>` : ''}`;
  $('chartcap').textContent = `${from ? 'この期間の収支・' : '通算・'}${pts.length}開催日分。払戻が確定した馬券のみ。`;
}
const ro = new ResizeObserver(drawChart); ro.observe(svg);

function fillSelect(el, opts, allLabel){
  const cur = el.value;
  el.innerHTML = `<option value="">${allLabel}</option>` + opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
  if ([...el.options].some(o => o.value === cur)) el.value = cur;
}
function renderList(){
  const months = [...new Set(bets.map(b => String(b.date).slice(0, 7)))].sort().reverse();
  fillSelect($('f-month'), months.map(m => [m, m.replace(/^(\d{4})-(\d{2})$/, (_, y, mo) => `${y}年${+mo}月`)]), 'すべて');
  fillSelect($('f-course'), [...new Set(bets.map(b => b.course).filter(Boolean))].map(c => [c, c]), 'すべて');
  fillSelect($('f-type'), [...new Set(bets.map(b => b.type).filter(Boolean))].map(c => [c, c]), 'すべて');
  const fm = $('f-month').value, fc = $('f-course').value, ft = $('f-type').value;
  const arr = sortBets(bets.filter(b => (!fm || String(b.date).startsWith(fm)) && (!fc || b.course === fc) && (!ft || b.type === ft)));
  $('l-count').textContent = arr.length + '件';
  $('l-table').innerHTML = bets.length ? foldTree(arr, !!(fm || fc || ft)) : emptyAll();
}
['f-month', 'f-course', 'f-type'].forEach(id => $(id).addEventListener('change', renderList));

// 分析の表の金額：10万円以上は「13.9万」と短くして、横にはみ出さないようにする
const short = n => Math.abs(n) >= 100000 ? (Math.floor(Math.abs(n) / 1000) / 10).toLocaleString('ja-JP', { minimumFractionDigits: 1 }) + '万' : num(Math.abs(n));
const pmShort = n => n > 0 ? '+' + short(n) : n < 0 ? '寄付 ' + short(n) : '±0';
function groupTable(keyFn, order){
  const g = {}; bets.forEach(b => { const k = keyFn(b); if (k == null) return; (g[k] = g[k] || []).push(b); });
  let keys = Object.keys(g);
  keys = order ? order.filter(k => g[k]).concat(keys.filter(k => !order.includes(k))) : keys.sort((a, b) => stats(g[b]).stake - stats(g[a]).stake);
  const rows = keys.map(k => [k, stats(g[k])]).filter(([, s]) => s.n);
  if (!rows.length) return '<div class="empty"><p>まだ集計できる馬券がありません。</p></div>';
  // 1区分＝1行。棒グラフと「円」を省いて、横スライドなしで6項目を全部見せる（単位は見出しの横に書く）
  return `<table class="gt"><thead><tr><th>区分</th><th>点数</th><th>購入</th><th>収支</th><th>的中率</th><th>回収率</th></tr></thead><tbody>${rows.map(([k, s]) => `<tr><td>${esc(k.replace('番人気', '番'))}</td><td>${s.n}</td><td>${short(s.stake)}</td><td class="${cls(s.profit)}">${pmShort(s.profit)}</td><td>${pct(s.hit)}</td><td class="${s.roi >= 1 ? 'pos' : ''}">${pct(s.roi)}</td></tr>`).join('')}</tbody></table>`;
}
const NINKI = ['1〜3番人気', '4〜6番人気', '7〜9番人気', '10〜19番人気', '20番人気以下'];
const ninkiBand = b => { const n = +b.ninki; if (!n) return null; return NINKI[n <= 3 ? 0 : n <= 6 ? 1 : n <= 9 ? 2 : n <= 19 ? 3 : 4]; };
function renderAnalysis(){
  $('a-type').innerHTML = groupTable(b => b.type || null, TYPES);
  $('a-course').innerHTML = groupTable(b => b.course || null);
  $('a-ninki').innerHTML = groupTable(ninkiBand, NINKI);
}
function renderAll(){
  unsentB = unsent('bets'); unsentY = unsent('predictions');
  renderHome(); renderList(); renderAnalysis(); renderYosou();
  $('meta').textContent = bets.length ? `記録 ${bets.length}点` : '創刊号';
}

// ---------- 入力フォーム ----------
let editId = null, keepForm = false;
$('i-raceNo').innerHTML = '<option value="">—</option>' + Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}">${i + 1}R</option>`).join('');
const chipSet = (box, list) => { $(box).innerHTML = list.map(v => `<button type="button" aria-pressed="false" data-v="${esc(v)}">${esc(v)}</button>`).join(''); };
chipSet('c-course', COURSES); chipSet('c-type', TYPES);
const pressChip = (box, v) => $(box).querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === v ? 'true' : 'false'));
let selType = '';
$('c-course').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; $('i-course').value = b.dataset.v; pressChip('c-course', b.dataset.v); });
$('i-course').addEventListener('input', () => pressChip('c-course', $('i-course').value.trim()));
$('c-type').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; selType = b.dataset.v; pressChip('c-type', selType); });

function resetForm(){
  editId = null; $('betform').reset(); selType = ''; pressChip('c-type', '');
  const last = store.get('keiba.last') || {};
  $('i-date').value = last.date || today();
  $('i-course').value = last.course || ''; pressChip('c-course', last.course || '');
  $('i-raceNo').value = '';
  $('a-title').textContent = '馬券を記録する'; $('a-sub').textContent = '';
  $('b-save').textContent = '記録する'; $('b-del').hidden = true; $('b-cancel').hidden = true; $('a-msg').textContent = '';
}
function openEdit(id){
  const b = bets.find(x => x.id === id); if (!b) return;
  resetForm(); editId = id;
  $('i-date').value = b.date || ''; $('i-course').value = b.course || ''; pressChip('c-course', b.course || '');
  $('i-raceNo').value = b.raceNo || ''; $('i-raceName').value = b.raceName || '';
  selType = b.type || ''; pressChip('c-type', selType);
  $('i-selection').value = b.selection || ''; $('i-ninki').value = b.ninki ?? ''; $('i-odds').value = b.odds ?? '';
  $('i-stake').value = b.stake ?? ''; $('i-payout').value = b.payout ?? '';
  $('a-title').textContent = '記録を修正する'; $('a-sub').textContent = '払戻が出たらここで入れられます';
  $('b-save').textContent = '修正を保存'; $('b-del').hidden = false; $('b-cancel').hidden = false;
  keepForm = true; location.hash = 'add';
}
document.addEventListener('click', e => { const tr = e.target.closest('.bet[data-id]'); if (tr) openEdit(tr.dataset.id); });
document.addEventListener('keydown', e => { if (e.key === 'Enter'){ const tr = e.target.closest?.('.bet[data-id]'); if (tr) openEdit(tr.dataset.id); } });

const numOrNull = v => v === '' ? null : Number(v);
function toast(t){ const el = $('toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('on'), 2200); }

$('betform').addEventListener('submit', async e => {
  e.preventDefault();
  const msg = $('a-msg'); msg.className = 'msg err';
  if (!cfg.token){ msg.innerHTML = '先に<a href="#settings">設定</a>でトークンを入れてください。'; return; }
  const course = $('i-course').value.trim();
  if (!course){ msg.textContent = '競馬場を選んでください。'; return; }
  if (!selType){ msg.textContent = '券種を選んでください。'; return; }
  const rec = {
    date: $('i-date').value, course, raceNo: numOrNull($('i-raceNo').value), raceName: $('i-raceName').value.trim(),
    type: selType, selection: $('i-selection').value.trim(), ninki: numOrNull($('i-ninki').value), odds: numOrNull($('i-odds').value),
    stake: Number($('i-stake').value), payout: numOrNull($('i-payout').value), updatedAt: new Date().toISOString()
  };
  try {
    if (editId){
      const id = editId, old = bets.find(b => b.id === id); if (!old) throw new Error('この記録は、ほかで消されていました。');
      change('bets', 'edit', id, { v: changed(old, rec) }, `修正: ${rec.date} ${course}${rec.raceNo || ''}R ${selType}`);
      toast('修正しました'); location.hash = 'list';
    } else {
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      change('bets', 'add', id, { v: { id, ...rec, createdAt: rec.updatedAt } }, `記録: ${rec.date} ${course}${rec.raceNo || ''}R ${selType}`);
      store.set('keiba.last', { date: rec.date, course });
      toast('記録しました'); resetForm();
    }
  } catch (err){ msg.className = 'msg err'; msg.textContent = err.message; }
});
let delArmed = false;
$('b-del').addEventListener('click', async () => {
  if (!delArmed){ delArmed = true; $('b-del').textContent = 'もう一度押すと削除'; setTimeout(() => { delArmed = false; $('b-del').textContent = '削除'; }, 4000); return; }
  delArmed = false; const id = editId;
  try { change('bets', 'del', id, {}, '削除: ' + id); toast('削除しました'); location.hash = 'list'; }
  catch (err){ $('a-msg').className = 'msg err'; $('a-msg').textContent = err.message; }
  $('b-del').textContent = '削除';
});
$('b-cancel').addEventListener('click', () => { location.hash = 'list'; });

// ---------- 予想の面（12/24） ----------
// predictions.json の1件：id・date・course・raceNo・raceName・marks（mark 印／no 馬番／name 馬名／finish 着順／ninki 人気）
//   ・reason（理由）・confidence（自信度 1〜3）・review（ふり返り）・tags（あとから Claude が付ける）・createdAt・updatedAt
//   finish は数字か「中止・取消・除外」。結果がまだなら null
const MARKS = ['◎', '○', '▲'], CONF = ['低', '中', '高'];
let yFilter = 'wait', yDraft = null, yRes = null;
const yDone = p => (p.marks || []).every(m => m.finish != null);
const finText = f => typeof f === 'number' ? f + '着' : f;
const yHead = p => `<span class="rdate">${fmtDate(p.date)}</span><b>${esc(p.course)}${esc(p.raceNo)}R</b>${p.raceName ? `<small>${esc(p.raceName)}</small>` : ''}`;
const markLine = m => `<div class="mk${m.finish >= 1 && m.finish <= 3 ? ' in' : ''}"><span class="mm">${esc(m.mark)}</span><span class="un">${esc(m.no)}</span><span class="nm">${esc(m.name)}</span><span class="rs">${m.finish != null ? `<b>${esc(finText(m.finish))}</b>${m.ninki ? ` ${esc(m.ninki)}番人気` : ''}` : ''}</span></div>`;
const pips = c => `<span class="pips" aria-label="自信度 ${CONF[c - 1] || ''}">自信 ${[1, 2, 3].map(i => `<i class="${i <= c ? 'on' : ''}"></i>`).join('')}</span>`;
function yCard(p){
  // 同じ「日付・競馬場・レース番号」の馬券があれば、並べて見せる
  const mine = bets.filter(b => b.date === p.date && b.course === p.course && +b.raceNo === +p.raceNo), done = yDone(p);
  const extra = (label, text) => `<p class="memo"><span>${label}</span>${esc(text)}</p>`;
  return `<article class="rblock"><div class="rhead"><span class="rname">${yHead(p)}</span>${unsentY.has(p.id) ? '<span class="unsent">未送信</span>' : ''}${done ? '' : '<span class="wait">結果待ち</span>'}</div><div class="pb">
    ${(p.marks || []).map(markLine).join('')}${p.reason ? `<p class="why">${esc(p.reason)}</p>` : ''}
    ${(p.tags || []).length ? extra('タグ', p.tags.join('・')) : ''}${mine.length ? extra('買った馬券', sumText(mine)) : ''}${p.review ? extra('ふり返り', p.review) : ''}
    <div class="act">${pips(p.confidence)}<button type="button" data-yed="${esc(p.id)}">予想を直す</button><button type="button" class="${done ? '' : 'hot'}" data-yrs="${esc(p.id)}">${done ? '結果を直す' : '結果を入れる'}</button></div></div></article>`;
}
function renderYosou(){
  const a = preds.filter(p => yFilter === 'all' || !yDone(p)).sort((x, y) => String(y.date).localeCompare(String(x.date)) || (+y.raceNo || 0) - (+x.raceNo || 0));
  $('y-cards').innerHTML = a.map(yCard).join('') || `<div class="empty"><p>${preds.length ? '結果待ちの予想はありません。' : 'まだ予想がありません。右下のボタンから書けます。'}</p></div>`;
  document.querySelectorAll('#y-flt button').forEach(b => b.setAttribute('aria-pressed', b.dataset.f === yFilter));
  // 分析の面の「予想」
  const done = preds.filter(yDone);
  $('ya-mark').innerHTML = yTable(MARKS.map(k => [k, done.flatMap(p => p.marks.filter(m => m.mark === k))]));
  const top = p => p.marks.find(m => m.mark === '◎');
  $('ya-conf').innerHTML = yTable([3, 2, 1].map(c => [CONF[c - 1], done.filter(p => +p.confidence === c).map(top).filter(Boolean)]));
  const tags = [...new Set(done.flatMap(p => p.tags || []))];
  $('ya-tag').innerHTML = tags.length ? yTable(tags.map(t => [t, done.filter(p => (p.tags || []).includes(t)).map(top).filter(Boolean)]).sort((x, y) => y[1].length - x[1].length))
    : '<div class="empty"><p>予想がたまったら、Claude に「予想を整理して」と頼むと、ここに出ます。</p></div>';
}
function yTable(groups){
  const rows = groups.map(([k, ms]) => [k, ms.filter(m => m.finish !== '取消' && m.finish !== '除外')]).filter(([, ms]) => ms.length);
  if (!rows.length) return '<div class="empty"><p>まだ結果が入った予想がありません。</p></div>';
  const rate = (ms, n) => pct(ms.filter(m => m.finish >= 1 && m.finish <= n).length / ms.length);
  return `<table class="gt"><thead><tr><th>区分</th><th>件数</th><th>勝率</th><th>連対率</th><th>3着内率</th></tr></thead><tbody>${rows.map(([k, ms]) => `<tr><td>${esc(k)}</td><td>${ms.length}</td><td>${rate(ms, 1)}</td><td>${rate(ms, 2)}</td><td>${rate(ms, 3)}</td></tr>`).join('')}</tbody></table>`;
}
function yShow(v){
  ['list', 'form', 'result'].forEach(k => $('yv-' + k).classList.toggle('on', k === v));
  document.querySelectorAll('.yv.on .pscroll').forEach(el => { el.scrollTop = 0; });
}
let anMode = store.get('keiba.an') === 'yosou' ? 'yosou' : 'bets';
function anShow(){
  $('an-bets').hidden = anMode !== 'bets'; $('an-yosou').hidden = anMode !== 'yosou';
  document.querySelectorAll('#an button').forEach(b => b.setAttribute('aria-pressed', b.dataset.a === anMode));
}
$('an').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; anMode = b.dataset.a; store.set('keiba.an', anMode); anShow(); });
$('y-flt').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; yFilter = b.dataset.f; renderYosou(); });
$('t-yosou').addEventListener('click', () => yShow('list'));
document.querySelectorAll('[data-yback]').forEach(b => b.addEventListener('click', () => yShow('list')));

// 書く・直す
const opt = (v, l, cur) => `<option value="${esc(v)}"${String(cur ?? '') === String(v) ? ' selected' : ''}>${esc(l)}</option>`;
const seq = (n, from = 1) => Array.from({ length: n }, (_, i) => i + from);
$('y-no').innerHTML = seq(12).map(n => opt(n, n + 'R')).join('');
$('y-marks').innerHTML = MARKS.map((k, i) => `<div class="mi"><span>${k}</span><select id="y-u${i}" aria-label="${k}の馬番">${opt('', '馬番')}${seq(18).map(n => opt(n, n)).join('')}</select><input id="y-n${i}" aria-label="${k}の馬の名前" placeholder="馬の名前（空欄でもOK）"></div>`).join('');
chipSet('y-course', COURSES);
$('y-conf').innerHTML = CONF.map((c, i) => `<button type="button" data-v="${i + 1}">${c}</button>`).join('');
const yChips = () => { pressChip('y-course', yDraft.course); pressChip('y-conf', String(yDraft.confidence)); };
function yOpen(d){
  yDraft = d;
  $('y-title').textContent = d.id ? '予想を直す' : '予想を書く';
  $('y-date').value = d.date; $('y-no').value = d.raceNo; $('y-name').value = d.raceName; $('y-why').value = d.reason;
  MARKS.forEach((k, i) => { const m = d.marks.find(x => x.mark === k); $('y-u' + i).value = m?.no ?? ''; $('y-n' + i).value = m?.name ?? ''; });
  $('y-del').hidden = !d.id && !d.kept; $('y-del').textContent = '消す'; $('y-msg').textContent = '';
  yChips(); yShow('form');
}
function yRead(){
  Object.assign(yDraft, { date: $('y-date').value, raceNo: +$('y-no').value, raceName: $('y-name').value.trim(), reason: $('y-why').value.trim(),
    marks: MARKS.map((mark, i) => ({ mark, no: numOrNull($('y-u' + i).value), name: $('y-n' + i).value.trim() })) });
  // 新しい予想の書きかけは、この端末に控えておく（途中でアプリを閉じても消えないように）
  if (!yDraft.id) store.set('keiba.draft', yDraft);
}
$('yform').addEventListener('input', yRead); $('yform').addEventListener('change', yRead);
$('y-course').addEventListener('click', e => { const b = e.target.closest('button'); if (b){ yDraft.course = b.dataset.v; yChips(); yRead(); } });
$('y-conf').addEventListener('click', e => { const b = e.target.closest('button'); if (b){ yDraft.confidence = +b.dataset.v; yChips(); yRead(); } });
$('y-new').addEventListener('click', () => {
  const kept = store.get('keiba.draft');
  yOpen(kept ? { ...kept, kept: true } : { date: today(), course: '', raceNo: 11, raceName: '', marks: [], reason: '', confidence: 2 });
  if (kept) toast('書きかけの予想を開きました');
});
$('y-cards').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const p = preds.find(x => x.id === (b.dataset.yed || b.dataset.yrs)); if (!p) return;
  const copy = JSON.parse(JSON.stringify(p));
  if (b.dataset.yed) yOpen(copy); else yOpenRes(copy);
});
const needToken = msg => { if (cfg.token) return false; msg.innerHTML = '先に<a href="#settings">設定</a>でトークンを入れてください。'; return true; };
function ySave(msg, args, done){
  try { change('predictions', ...args); msg.textContent = ''; toast(done); yShow('list'); return true; }
  catch (err){ msg.className = 'msg err'; msg.textContent = err.message; return false; }
}
$('yform').addEventListener('submit', async e => {
  e.preventDefault(); yRead();
  const d = yDraft, msg = $('y-msg'), used = d.marks.filter(m => m.no), nos = used.map(m => m.no);
  msg.className = 'msg err';
  const ng = !d.date ? '日付を入れてください。' : !d.course ? '競馬場を選んでください。' : !d.marks[0].no ? '◎の馬番を選んでください。' : new Set(nos).size < nos.length ? '同じ馬番に2つの印が付いています。' : '';
  if (ng){ msg.textContent = ng; return; }
  if (needToken(msg)) return;
  const now = new Date().toISOString(), id = d.id || Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const rec = { date: d.date, course: d.course, raceNo: d.raceNo, raceName: d.raceName, reason: d.reason, confidence: d.confidence, updatedAt: now };
  const name = `${rec.date} ${rec.course}${rec.raceNo}R`;
  if (d.id){
    const old = preds.find(p => p.id === id); if (!old){ msg.textContent = 'この予想は、ほかで消されていました。'; return; }
    ySave(msg, ['marks', id, { v: changed(old, rec), marks: used }, `予想を修正: ${name}`], '修正しました');
  } else if (ySave(msg, ['add', id, { v: { id, ...rec, marks: withRes(used), review: '', tags: [], createdAt: now } }, `予想: ${name}`], '保存しました')) store.del('keiba.draft');
});
$('y-del').addEventListener('click', async () => {
  const b = $('y-del'); if (b.textContent === '消す'){ b.textContent = 'もう一度押すと消えます'; return; }
  if (!yDraft.id){ store.del('keiba.draft'); yShow('list'); toast('書きかけを消しました'); return; }
  const id = yDraft.id; ySave($('y-msg'), ['del', id, {}, '予想を削除: ' + id], '消しました');
});

// 結果を入れる
function yOpenRes(p){
  yRes = p; $('yr-msg').textContent = ''; $('yr-memo').value = p.review || '';
  $('yr-head').innerHTML = `<div class="rname">${yHead(p)}</div>${p.reason ? `<p class="why">${esc(p.reason)}</p>` : ''}`;
  yResRows(); yShow('result');
}
function yResRows(){
  $('yr-rows').innerHTML = yRes.marks.map((m, i) => `<div class="rr">${markLine({ ...m, finish: null })}
    <div class="chips five">${seq(5).map(n => `<button type="button" data-i="${i}" data-n="${n}" aria-pressed="${m.finish === n}">${n}着</button>`).join('')}</div>
    <div class="two"><select data-fin="${i}" aria-label="6着以下">${opt('', '6着以下はここ')}${[...seq(13, 6), '中止', '取消', '除外'].map(v => opt(v, finText(v), m.finish)).join('')}</select>
    <select data-pop="${i}" aria-label="人気">${opt('', '人気')}${seq(18).map(n => opt(n, n + '番人気', m.ninki)).join('')}</select></div></div>`).join('');
}
$('yr-rows').addEventListener('click', e => { const b = e.target.closest('[data-n]'); if (!b) return; const m = yRes.marks[b.dataset.i], n = +b.dataset.n; m.finish = m.finish === n ? null : n; yResRows(); });
$('yr-rows').addEventListener('change', e => {
  const { fin, pop } = e.target.dataset, v = e.target.value;
  if (fin != null){ yRes.marks[fin].finish = v === '' ? null : isNaN(v) ? v : +v; yResRows(); }
  if (pop != null) yRes.marks[pop].ninki = numOrNull(v);
});
$('yrform').addEventListener('submit', async e => {
  e.preventDefault(); const msg = $('yr-msg'); msg.className = 'msg err';
  if (!yDone(yRes)){ msg.textContent = '着順がまだの馬がいます。'; return; }
  if (needToken(msg)) return;
  const r = yRes, review = $('yr-memo').value.trim(), updatedAt = new Date().toISOString();
  yFilter = 'all';
  ySave(msg, ['result', r.id, { v: { review, updatedAt }, marks: r.marks.map(({ no, finish, ninki }) => ({ no, finish, ninki })) }, `予想の結果: ${r.date} ${r.course}${r.raceNo}R`], '結果を保存しました');
});

// ---------- 設定 ----------
$('s-repo').value = cfg.repo || ''; $('s-token').value = cfg.token || '';
$('setform').addEventListener('submit', async e => {
  e.preventDefault();
  const old = cfg, next = { repo: $('s-repo').value.trim() || 'kodama708/keiba-data', token: $('s-token').value.trim() }, msg = $('s-msg');
  if (pend.length && next.repo !== old.repo){ msg.className = 'msg err'; msg.textContent = `まだ送っていない記録が${pend.length}件あります。送り終わってから、置き場所を変えてください。`; return; } // 別の置き場所へ送ってしまうのを防ぐ
  cfg = next; msg.className = 'msg'; msg.textContent = 'つないでいます…';
  try { const { data } = await fetchData(), p = await fetchData(PFILE, 'predictions'); store.set('keiba.cfg', cfg); setBase('bets', data.bets); setBase('predictions', p.data.predictions); derive(); sync(); msg.textContent = `つながりました。記録は${data.bets.length}件です。`; $('status').hidden = true; }
  catch (err){ cfg = old; msg.className = 'msg err'; msg.textContent = (offline(err) ? 'ネットにつながりませんでした。' : err.message) + (old.token ? ' 前の設定のままにしてあります。' : ''); } // つながるのを確かめてから覚える
});
$('s-clear').addEventListener('click', () => {
  if (pend.length && !$('s-clear').dataset.sure){ $('s-clear').dataset.sure = 1; $('s-msg').className = 'msg err'; $('s-msg').textContent = `まだ送っていない記録が${pend.length}件あり、消すと戻りません。それでも消すなら、もう一度押してください。`; return; }
  delete $('s-clear').dataset.sure; pend = []; store.del(PEND); base.bets = []; base.predictions = []; store.del('keiba.cfg'); store.del('keiba.cache'); store.del('keiba.pcache'); store.del('keiba.draft'); cfg = { repo: 'kodama708/keiba-data', token: '' }; $('s-token').value = ''; bets = []; preds = []; renderAll(); $('s-msg').textContent = 'この端末からトークンと記録の控えを消しました。'; });

// ---------- 画面の切り替え ----------
const pages = ['home', 'yosou', 'list', 'add', 'analysis', 'settings'];
function route(){
  const h = location.hash.slice(1), p = pages.includes(h) ? h : 'home';
  pages.forEach(k => { $('p-' + k).classList.toggle('on', k === p); const t = $('t-' + k); if (t){ if (k === p) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current'); } });
  if (p === 'add' && !keepForm) resetForm();
  keepForm = false;
  if (p === 'home') requestAnimationFrame(drawChart);
  document.querySelectorAll('.pscroll').forEach(el => { el.scrollTop = 0; });
}
window.addEventListener('hashchange', route);
// 折りたたみの開け閉めを覚えておく（絞り込みを変えても戻らないように）
$('l-table').addEventListener('toggle', e => { const d = e.target; if (!d.matches?.('details.fold') || $('f-month').value || $('f-course').value || $('f-type').value) return; d.open ? openGroups.add(d.dataset.k) : openGroups.delete(d.dataset.k); }, true);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });
window.addEventListener('online', sync);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {}); // 電波がなくても開けるようにする
navigator.storage?.persist?.().catch(() => {});
yShow('list'); anShow(); resetForm(); route(); derive(); sync();
}
