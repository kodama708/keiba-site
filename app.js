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
const FILE = 'bets.json';

// ---------- 端末に覚えておくもの ----------
const store = {
  get(k){ try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v){ try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k){ try { localStorage.removeItem(k); } catch {} }
};
let cfg = store.get('keiba.cfg') || { repo: 'kodama708/keiba-data', token: '' };
let bets = (store.get('keiba.cache') || {}).bets || [];

// ---------- GitHub とのやりとり ----------
const b64enc = str => { const b = new TextEncoder().encode(str); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); };
const b64dec = b64 => { const s = atob(b64.replace(/\n/g, '')); const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return new TextDecoder().decode(b); };
const api = (path, opt = {}) => fetch(`https://api.github.com/repos/${cfg.repo}/contents/${path}`, {
  cache: 'no-store', ...opt,
  headers: { Authorization: `Bearer ${cfg.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opt.headers || {}) }
});
async function fetchData(){
  const r = await api(FILE + '?t=' + Date.now());
  if (r.status === 404) return { data: { bets: [] }, sha: null };
  if (r.status === 401 || r.status === 403) throw new Error('トークンが正しくないか、権限が足りません。設定を見直してください。');
  if (!r.ok) throw new Error('読み込みに失敗しました（' + r.status + '）');
  const j = await r.json();
  const data = JSON.parse(b64dec(j.content || '') || '{"bets":[]}');
  return { data: Array.isArray(data.bets) ? data : { bets: [] }, sha: j.sha };
}
async function saveData(change, message){
  for (let attempt = 0; attempt < 2; attempt++){
    const { data, sha } = await fetchData();
    data.bets = change(data.bets);
    const r = await api(FILE, { method: 'PUT', body: JSON.stringify({ message, content: b64enc(JSON.stringify(data, null, 1) + '\n'), ...(sha ? { sha } : {}) }) });
    if (r.ok){ setBets(data.bets); return; }
    if (r.status !== 409 && r.status !== 422) throw new Error('保存に失敗しました（' + r.status + '）');
  }
  throw new Error('同時に書き換えがあり、保存できませんでした。もう一度押してください。');
}
function setBets(b){ bets = b; store.set('keiba.cache', { bets, at: Date.now() }); renderAll(); }
async function sync(){
  const st = $('status');
  if (!cfg.token){ st.hidden = false; st.innerHTML = '記録とつなぐには、<a href="#settings">設定</a>でトークンを入れてください。'; return; }
  try { const { data } = await fetchData(); setBets(data.bets); st.hidden = true; }
  catch (e){ st.hidden = false; st.textContent = (navigator.onLine ? '' : 'オフラインです。前回の記録を表示しています。') + (navigator.onLine ? e.message : ''); }
}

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
function betLine(b){
  const done = b.payout != null, hit = done && +b.payout > 0, p = done ? (+b.payout) - (+b.stake || 0) : 0;
  const pop = b.ninki != null ? esc(b.ninki) + '番人気' : '', odds = b.odds != null ? esc(b.odds) + '倍' : '';
  const po = [pop, odds].filter(Boolean).join('・');
  return `<div class="bet click ${hit ? 'hit' : ''}" data-id="${esc(b.id)}" tabindex="0" role="button">
    <div class="l1"><span class="stamp">${hit ? '的中' : ''}</span><span class="mark">${esc(b.type)}</span><span class="sel">${esc(b.selection)}</span><b class="pf ${done ? cls(p) : ''}">${done ? esc(pm(p)) : '<span class="pend">未確定</span>'}</b></div>
    <div class="l2">${po ? po + '　' : ''}${yen(+b.stake || 0)} → ${done ? yen(+b.payout) : '未確定'}</div></div>`;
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
  renderHome(); renderList(); renderAnalysis();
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
function busy(on){ ['b-save', 'b-del', 'b-cancel'].forEach(id => $(id).disabled = on); }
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
  busy(true); msg.className = 'msg'; msg.textContent = '保存しています…';
  try {
    if (editId){
      const id = editId;
      await saveData(list => list.map(b => b.id === id ? { ...b, ...rec } : b), `修正: ${rec.date} ${course}${rec.raceNo || ''}R ${selType}`);
      toast('修正しました'); location.hash = 'list';
    } else {
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      await saveData(list => list.concat({ id, ...rec, createdAt: rec.updatedAt }), `記録: ${rec.date} ${course}${rec.raceNo || ''}R ${selType}`);
      store.set('keiba.last', { date: rec.date, course });
      toast('記録しました'); resetForm();
    }
  } catch (err){ msg.className = 'msg err'; msg.textContent = err.message; }
  busy(false);
});
let delArmed = false;
$('b-del').addEventListener('click', async () => {
  if (!delArmed){ delArmed = true; $('b-del').textContent = 'もう一度押すと削除'; setTimeout(() => { delArmed = false; $('b-del').textContent = '削除'; }, 4000); return; }
  delArmed = false; const id = editId; busy(true);
  try { await saveData(list => list.filter(b => b.id !== id), '削除: ' + id); toast('削除しました'); location.hash = 'list'; }
  catch (err){ $('a-msg').className = 'msg err'; $('a-msg').textContent = err.message; }
  busy(false); $('b-del').textContent = '削除';
});
$('b-cancel').addEventListener('click', () => { location.hash = 'list'; });

// ---------- 設定 ----------
$('s-repo').value = cfg.repo || ''; $('s-token').value = cfg.token || '';
$('setform').addEventListener('submit', async e => {
  e.preventDefault();
  cfg = { repo: $('s-repo').value.trim() || 'kodama708/keiba-data', token: $('s-token').value.trim() };
  store.set('keiba.cfg', cfg);
  const msg = $('s-msg'); msg.className = 'msg'; msg.textContent = 'つないでいます…';
  try { const { data } = await fetchData(); setBets(data.bets); msg.textContent = `つながりました。記録は${data.bets.length}件です。`; $('status').hidden = true; }
  catch (err){ msg.className = 'msg err'; msg.textContent = err.message; }
});
$('s-clear').addEventListener('click', () => { store.del('keiba.cfg'); store.del('keiba.cache'); cfg = { repo: 'kodama708/keiba-data', token: '' }; $('s-token').value = ''; bets = []; renderAll(); $('s-msg').textContent = 'この端末からトークンと記録の控えを消しました。'; });

// ---------- 画面の切り替え ----------
const pages = ['home', 'list', 'add', 'analysis', 'settings'];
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
resetForm(); route(); renderAll(); sync();
}
