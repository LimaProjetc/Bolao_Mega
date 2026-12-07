const SEED = {
  conc: '',
  draw: [null, null, null, null, null, null],
  parts: [],
};
const KEY = 'bolao_dpsp_v1';
const $ = (s) => document.querySelector(s);
const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]
  );
const pad = (n) => String(n).padStart(2, '0');
const clone = (o) => JSON.parse(JSON.stringify(o));
const norm = (s) =>
  String(s)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
const fmt = (v) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const pn = (s) =>
  parseFloat(
    String(s == null ? '' : s)
      .trim()
      .replace(',', '.')
  ) || 0;
const price = (N) => pn(S.pr && S.pr[N]);
function autoPr(silent) {
  const b = pn(S.base);
  S.pr = S.pr || {};
  for (let n = 6; n <= 20; n++) S.pr[n] = (b * C(n, 6)).toFixed(2).replace('.', ',');
  if (!silent) {
    save();
    renderPrices();
    renderResults();
  }
}
function renderPrices() {
  $('#base').value = S.base;
  $('#prg').innerHTML = Array.from({ length: 15 }, (_, i) => i + 6)
    .map(
      (n) =>
        `<label>${n} dezenas<input inputmode="decimal" value="${esc(S.pr[n] == null ? '' : S.pr[n])}" oninput="S.pr[${n}]=this.value;save();renderResults()"></label>`
    )
    .join('');
}
let S;
try {
  const r = localStorage.getItem(KEY);
  if (r) S = JSON.parse(r);
} catch (e) {}
if (!S || !Array.isArray(S.parts) || !Array.isArray(S.draw)) S = clone(SEED);
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(S));
  } catch (e) {}
}
function msg(t, bad) {
  const m = $('#msg');
  m.textContent = t;
  m.className = bad ? 'er' : 'mu';
}
const armed = {};
function arm(id, btn, fn, lbl) {
  if (armed[id]) {
    armed[id] = 0;
    btn.textContent = lbl;
    fn();
    return;
  }
  armed[id] = 1;
  btn.textContent = 'Confirmar?';
  setTimeout(() => {
    armed[id] = 0;
    btn.textContent = lbl;
  }, 3000);
}

/* Lê um jogo por linha; válido = 6 dezenas distintas entre 1 e 60 */
function parse(t) {
  const out = [];
  let k = 0;
  String(t || '')
    .split('\n')
    .forEach((l) => {
      if (!l.trim()) return;
      k++;
      const m = (l.match(/\d+/g) || []).map(Number);
      const ok =
        m.length >= 6 &&
        m.length <= 20 &&
        new Set(m).size === m.length &&
        m.every((n) => n >= 1 && n <= 60);
      out.push({ k, ok, g: ok ? m.slice().sort((a, b) => a - b) : m });
    });
  return out;
}
const dset = () => new Set(S.draw.filter((n) => Number.isInteger(n) && n >= 1 && n <= 60));
const C = (n, r) => {
  if (r < 0 || r > n) return 0;
  let x = 1;
  for (let i = 1; i <= r; i++) x = (x * (n - r + i)) / i;
  return Math.round(x);
};

/* Sorteio */
function renderDraw() {
  $('#conc').value = S.conc || '';
  $('#draw').innerHTML = S.draw
    .map(
      (v, i) =>
        `<input type="number" min="1" max="60" inputmode="numeric" aria-label="Dezena ${i + 1}" value="${v == null ? '' : v}" oninput="sd(${i},this)">`
    )
    .join('');
  dupMark();
}
function sd(i, el) {
  const v = parseInt(el.value, 10);
  S.draw[i] = Number.isInteger(v) && v >= 1 && v <= 60 ? v : null;
  dupMark();
  save();
  renderResults();
}
function dupMark() {
  const els = [...document.querySelectorAll('#draw input')];
  els.forEach((e, i) => {
    const raw = e.value.trim();
    const bad =
      raw !== '' && (S.draw[i] == null || S.draw.filter((x) => x === S.draw[i]).length > 1);
    e.classList.toggle('dup', bad);
  });
}
function rnd() {
  const s = new Set();
  while (s.size < 6) s.add(1 + Math.floor(Math.random() * 60));
  S.draw = [...s].sort((a, b) => a - b);
  save();
  renderDraw();
  renderResults();
}
function clr() {
  S.draw = [null, null, null, null, null, null];
  save();
  renderDraw();
  renderResults();
}

/* Resultados */
function renderResults() {
  const d = dset();
  const openN = new Set(
    [...document.querySelectorAll('#res details[open]')].map((e) => e.dataset.n)
  );
  const R = S.parts
    .filter((p) => p.on)
    .map((p) => {
      const gs = parse(p.t)
        .filter((x) => x.ok)
        .map((x) => {
          const h = x.g.filter((n) => d.has(n)).length,
            N = x.g.length;
          return {
            ...x,
            h,
            c: { 4: C(h, 4) * C(N - h, 2), 5: C(h, 5) * C(N - h, 1), 6: C(h, 6) },
            cost: price(N),
          };
        });
      return {
        p,
        gs,
        cost: gs.reduce((a, x) => a + x.cost, 0),
        best: gs.reduce((a, x) => Math.max(a, x.h), 0),
        tot: gs.reduce((a, x) => a + x.h, 0),
      };
    });
  R.sort((a, b) => b.best - a.best || b.tot - a.tot || a.p.n.localeCompare(b.p.n, 'pt'));
  const full = d.size === 6 && S.draw.every((n) => n != null);
  $('#st').textContent = full
    ? 'Sorteio completo ✔'
    : 'Faltam ' + (6 - d.size) + ' dezena(s) válida(s)';
  $('#prizes').innerHTML = [
    [4, 'Quadra'],
    [5, 'Quina'],
    [6, 'Sena'],
  ]
    .map(([k, nm]) => {
      const w = R.map((r) => ({
        n: r.p.n,
        j: r.gs
          .filter((x) => x.c[k] > 0)
          .map((x) => 'J' + x.k + (x.c[k] > 1 ? ' ×' + x.c[k] : '')),
      })).filter((x) => x.j.length);
      const body = w.length
        ? '<ul>' +
          w
            .map((x) => `<li>${esc(x.n)} <span class="mu">(${x.j.join(', ')})</span></li>`)
            .join('') +
          '</ul>'
        : `<div class="mu" style="margin-top:4px">${full ? (k === 6 ? 'Não foi dessa vez' : 'Sem ganhadores') : '—'}</div>`;
      return `<div class="pz${k === 6 && w.length ? ' win' : ''}"><h3>${nm}${k === 6 && w.length ? ' 🎉 GANHADOR!!!' : ''}</h3><b>${w.length}</b>${body}</div>`;
    })
    .join('');
  const q = norm($('#flt').value.trim());
  const RF = R.map((r, i) => ({ r, i })).filter((o) => !q || norm(o.r.p.n).includes(q));
  $('#fsum').textContent = q
    ? RF.length +
      ' de ' +
      R.length +
      ' participante(s) · custo dos jogos filtrados: ' +
      fmt(RF.reduce((a, o) => a + o.r.cost, 0))
    : '';
  $('#res').innerHTML =
    RF.map(
      ({ r, i }) =>
        `<details class="rw" data-n="${esc(r.p.n)}"${openN.has(r.p.n) ? ' open' : ''}><summary><span class="pos">${i + 1}º</span><span class="nm">${esc(r.p.n) || '(sem nome)'}</span><span class="chips">${r.gs.map((x) => `<i class="h h${x.h}" title="Jogo ${x.k} · ${x.g.length} dezenas">${x.h}</i>`).join('') || '<em class="mu">sem jogos válidos</em>'}</span><span class="bt" title="Melhor jogo">${r.best}</span><span class="mu" title="Custo dos jogos" style="min-width:84px;text-align:right">${fmt(r.cost)}</span></summary><div class="gm">${r.gs.map((x) => `<div><small>J${x.k}</small>${x.g.map((n) => `<span class="n${d.has(n) ? ' hit' : ''}">${pad(n)}</span>`).join('')} <b>${x.h}</b>${x.g.length > 6 ? ` <span class="mu">(${x.g.length} dezenas)</span>` : ''} <span class="mu">· ${fmt(x.cost)}</span></div>`).join('')}</div></details>`
    ).join('') ||
    `<p class="mu">${R.length ? 'Nenhum participante encontrado.' : 'Nenhum participante ativo.'}</p>`;
  /* custo total */
  const byN = {};
  let tot = 0;
  R.forEach((r) =>
    r.gs.forEach((x) => {
      const N = x.g.length;
      byN[N] = byN[N] || { q: 0, v: price(N) };
      byN[N].q++;
      tot += x.cost;
    })
  );
  $('#cost').innerHTML =
    Object.keys(byN)
      .sort((a, b) => a - b)
      .map(
        (N) =>
          `<div>${N} dezenas: ${byN[N].q} jogo(s) × ${fmt(byN[N].v)} = <b>${fmt(byN[N].q * byN[N].v)}</b>${byN[N].v ? '' : ' <span class="er">· informe o valor</span>'}</div>`
      )
      .join('') +
    `<div style="margin-top:6px;font-size:1.1rem">Total dos jogos: <b>${fmt(tot)}</b></div>`;
  /* estatísticas */
  const fr = {},
    seen = {};
  let ng = 0;
  R.forEach((r) =>
    r.gs.forEach((x) => {
      ng++;
      x.g.forEach((n) => (fr[n] = (fr[n] || 0) + 1));
      const key = x.g.join('-');
      (seen[key] = seen[key] || []).push((r.p.n || '?') + ' J' + x.k);
    })
  );
  const bad = S.parts
    .filter((p) => p.on)
    .reduce((a, p) => a + parse(p.t).filter((x) => !x.ok).length, 0);
  $('#stats').innerHTML =
    `<div><b>${R.length}</b><span class="mu">participantes</span></div><div><b>${ng}</b><span class="mu">jogos válidos</span></div><div><b${bad ? ' class="er"' : ''}>${bad}</b><span class="mu">linhas inválidas</span></div><div><b>${fmt(tot)}</b><span class="mu">total apostado</span></div>`;
  $('#top').innerHTML =
    Object.entries(fr)
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, 10)
      .map(([n, c]) => `<span><b>${pad(n)}</b> ×${c}</span>`)
      .join('') || '<span class="mu">sem dados</span>';
  const rep = Object.values(seen).filter((a) => a.length > 1);
  $('#rep').innerHTML = rep.length
    ? '⚠ Jogos repetidos: ' + rep.map((a) => esc(a.join(' = '))).join(' · ')
    : 'Nenhum jogo repetido entre os participantes.';
}

/* Edição de participantes */
function renderParts(openIdx) {
  const openSet = new Set(
    [...document.querySelectorAll('#parts details[open]')].map((e) => +e.dataset.i)
  );
  if (openIdx != null) openSet.add(openIdx);
  $('#parts').innerHTML = S.parts
    .map(
      (p, i) =>
        `<details class="pe" data-i="${i}"${openSet.has(i) ? ' open' : ''}><summary><b id="s${i}">${esc(p.n) || '(sem nome)'}</b><span class="mu" id="m${i}"></span></summary><div class="pb"><div class="row"><input value="${esc(p.n)}" oninput="ed(${i},'n',this.value)" placeholder="Nome" style="flex:1;min-width:160px"><label class="ck"><input type="checkbox"${p.on ? ' checked' : ''} onchange="ed(${i},'on',this.checked)"> participa do bolão</label></div><textarea rows="${Math.max(3, parse(p.t).length + 1)}" oninput="ed(${i},'t',this.value)" placeholder="Um jogo por linha (6 a 20 dezenas), ex.: 05 13 22 24 39 51">${esc(p.t)}</textarea><div class="er" id="e${i}"></div><div><button class="b" onclick="arm('r${i}',this,()=>rm(${i}),'Remover participante')">Remover participante</button></div></div></details>`
    )
    .join('');
  S.parts.forEach((_, i) => meta(i));
}
function meta(i) {
  const p = S.parts[i],
    ps = parse(p.t),
    bad = ps.filter((x) => !x.ok);
  $('#m' + i).textContent =
    ' · ' + (ps.length - bad.length) + ' jogo(s)' + (p.on ? '' : ' · fora do bolão');
  $('#e' + i).textContent = bad.length
    ? 'Jogo(s) inválido(s): ' +
      bad.map((x) => 'J' + x.k).join(', ') +
      ' (use de 6 a 20 dezenas diferentes, entre 1 e 60)'
    : '';
}
function ed(i, f, v) {
  S.parts[i][f] = v;
  if (f === 'n') $('#s' + i).textContent = v || '(sem nome)';
  save();
  meta(i);
  renderResults();
}
function add() {
  const el = $('#newn'),
    n = el.value.trim();
  if (!n) {
    el.focus();
    return;
  }
  S.parts.push({ n, on: true, t: '' });
  el.value = '';
  save();
  renderParts(S.parts.length - 1);
  renderResults();
}
function rm(i) {
  S.parts.splice(i, 1);
  save();
  renderParts();
  renderResults();
}

/* Backup */
function bk() {
  $('#bkt').value = JSON.stringify(S);
  $('#bkt').select();
  msg('Backup gerado. Copie o texto e guarde em local seguro.');
}
function rs() {
  try {
    const o = JSON.parse($('#bkt').value);
    if (!o || !Array.isArray(o.parts)) throw 0;
    const dr = (Array.isArray(o.draw) ? o.draw : []).slice(0, 6);
    while (dr.length < 6) dr.push(null);
    S = {
      conc: String(o.conc || ''),
      draw: dr.map((n) => (Number.isInteger(n) ? n : null)),
      parts: o.parts.map((p) => ({
        n: String(p.n || ''),
        on: p.on !== false,
        t: String(p.t || ''),
      })),
      base: String(o.base || '6,00'),
      pr: o.pr && typeof o.pr === 'object' ? o.pr : null,
    };
    save();
    renderAll();
    msg('Backup restaurado com sucesso.');
  } catch (e) {
    msg('Texto de backup inválido.', 1);
  }
}
function orig() {
  const pr = S.pr,
    b = S.base;
  S = clone(SEED);
  S.pr = pr;
  S.base = b;
  save();
  renderAll();
  msg('Dados iniciais restaurados.');
}
function renderAll() {
  if (S.base == null) S.base = '6,00';
  if (!S.pr) autoPr(true);
  renderDraw();
  renderParts();
  renderPrices();
  renderResults();
}
renderAll();
