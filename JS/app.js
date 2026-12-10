import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth,
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
  sendPasswordResetEmail,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  getFirestore,
  doc,
  collection,
  getDoc,
  getDocs,
  setDoc,
  deleteDoc,
  onSnapshot,
  writeBatch,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';

/* ---------- Utilidades ---------- */
const LOCAL_KEY = 'bolao_dpsp_v1'; // chave usada pela versão antiga (localStorage)
const $ = (s) => document.querySelector(s);
const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]
  );
const pad = (n) => String(n).padStart(2, '0');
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
const C = (n, r) => {
  if (r < 0 || r > n) return 0;
  let x = 1;
  for (let i = 1; i <= r; i++) x = (x * (n - r + i)) / i;
  return Math.round(x);
};
const pad2 = (n) => String(n).padStart(2, '0');
function hoje() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
const isIso = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d);
const fmtData = (d) => (isIso(d) ? d.split('-').reverse().join('/') : d);
const expose = (o) => Object.assign(window, o); // os handlers inline do HTML usam estas funções

/* ---------- Estado ---------- */
const blank = () => ({
  conc: '',
  draw: [null, null, null, null, null, null],
  parts: [], // { id, n, on, t, uid, ord }
  base: '6,00',
  pr: null,
  aberto: true,
  exists: false,
  loaded: false,
});
let S = blank();
let user = null;
let isAdmin = false;
let dia = hoje(); // data do bolão aberto, no formato AAAA-MM-DD
let dates = []; // datas que já têm bolão salvo
let lastPrices = null;
let unsubs = [];
let dayTimer = null;
let dayDirty = false;
let pendingParts = false;
let inflight = 0;
let approved = false; // conta aprovada pelo organizador
let profileName = ''; // nome do cadastro (usado nos jogos de quem não é organizador)
let signupName = ''; // nome digitado no cadastro (o perfil ainda não chegou no onAuthStateChanged)
let unsubProfile = null;
let unsubUsers = null;
let usersList = [];
let lastPend = 0;
const partTimers = new Map(); // id -> timer de gravação (existe = edição local ainda não enviada)

const price = (N) => pn(S.pr && S.pr[N]);
const byId = (id) => S.parts.find((p) => p.id === id);
const canPart = (p) => !!user && (isAdmin || (p.uid === user.uid && S.aberto));
const inParts = () => !!(document.activeElement && document.activeElement.closest('#parts'));

/* ---------- Firebase ---------- */
const configured = !!firebaseConfig.apiKey && !firebaseConfig.apiKey.startsWith('COLE');
let auth, db;
if (configured) {
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
}
const dayRef = () => doc(db, 'bolao', dia);
const partsCol = () => collection(db, 'bolao', dia, 'participantes');

const AUTH_MSG = {
  'auth/invalid-email': 'E-mail inválido.',
  'auth/invalid-credential': 'E-mail ou senha incorretos.',
  'auth/user-not-found': 'E-mail ou senha incorretos.',
  'auth/wrong-password': 'E-mail ou senha incorretos.',
  'auth/email-already-in-use': 'Este e-mail já tem cadastro. Use "Entrar".',
  'auth/weak-password': 'Use uma senha com pelo menos 6 caracteres.',
  'auth/missing-password': 'Digite a senha.',
  'auth/too-many-requests': 'Muitas tentativas. Aguarde um pouco e tente de novo.',
  'auth/network-request-failed': 'Sem conexão com a internet.',
};
function erroMsg(e) {
  const c = (e && e.code) || '';
  if (c.includes('permission-denied'))
    return 'Sem permissão para esta ação (ou o bolão desta data já foi encerrado).';
  if (c.includes('unavailable')) return 'Sem conexão com o servidor. Tente de novo.';
  return AUTH_MSG[c] || (e && e.message) || 'Algo deu errado. Tente novamente.';
}

/* ---------- Avisos e status de gravação ---------- */
let toastTimer;
function notify(text, bad) {
  const t = $('#toast');
  t.textContent = text;
  t.className = 'toast' + (bad ? ' bad' : '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), bad ? 6000 : 3500);
}
function sync(state, text) {
  const el = $('#sync');
  el.dataset.s = state;
  el.textContent = text;
}
async function track(promise) {
  inflight++;
  sync('busy', 'Salvando…');
  try {
    await promise;
    inflight--;
    if (!inflight) sync('ok', 'Salvo ✔');
  } catch (e) {
    inflight--;
    sync('err', 'Não salvou');
    notify(erroMsg(e), true);
  }
}

/* ---------- Gravação (com atraso para não gravar a cada tecla) ---------- */
const dayPayload = () => ({
  conc: S.conc || '',
  draw: S.draw,
  base: S.base,
  pr: S.pr || {},
  aberto: !!S.aberto,
  atualizadoEm: serverTimestamp(),
});
function touchDay() {
  if (!isAdmin) return;
  dayDirty = true;
  sync('busy', 'Salvando…');
  clearTimeout(dayTimer);
  dayTimer = setTimeout(flushDay, 600);
}
function flushDay() {
  clearTimeout(dayTimer);
  if (!dayDirty) return;
  dayDirty = false;
  track(setDoc(dayRef(), dayPayload(), { merge: true }));
}
const partPayload = (p) => ({
  n: p.n,
  on: !!p.on,
  t: p.t,
  uid: p.uid,
  ord: p.ord,
  atualizadoEm: serverTimestamp(),
});
function touchPart(p) {
  if (!canPart(p)) return;
  clearTimeout(partTimers.get(p.id));
  partTimers.set(
    p.id,
    setTimeout(() => writePart(p.id), 600)
  );
  sync('busy', 'Salvando…');
}
function writePart(id) {
  clearTimeout(partTimers.get(id));
  partTimers.delete(id);
  const p = byId(id);
  if (p) track(setDoc(doc(partsCol(), id), partPayload(p)));
}
function flushAll() {
  if (!db || !user) return;
  flushDay();
  [...partTimers.keys()].forEach(writePart);
}
window.addEventListener('pagehide', flushAll);

/* ---------- Leitura em tempo real ---------- */
function teardown() {
  unsubs.forEach((f) => f());
  unsubs = [];
}
function onSnapErr(e) {
  sync('err', 'Sem acesso');
  notify(
    e.code === 'permission-denied'
      ? 'Sem permissão de leitura. Confira se as regras do Firestore foram publicadas.'
      : erroMsg(e),
    true
  );
}
function applyDay(snap) {
  S.loaded = true;
  S.exists = snap.exists();
  if (S.exists && !dayDirty) {
    const d = snap.data();
    S.aberto = d.aberto !== false;
    S.conc = d.conc || '';
    S.draw = Array.from({ length: 6 }, (_, i) =>
      d.draw && Number.isInteger(d.draw[i]) ? d.draw[i] : null
    );
    S.base = d.base == null ? '6,00' : String(d.base);
    S.pr = d.pr && typeof d.pr === 'object' && Object.keys(d.pr).length ? d.pr : null;
  }
  if (S.exists) {
    ensurePr();
    lastPrices = { base: S.base, pr: S.pr };
  }
  renderDay();
}
function fromDoc(d) {
  const x = d.data();
  return {
    id: d.id,
    n: String(x.n || ''),
    on: x.on !== false,
    t: String(x.t || ''),
    uid: x.uid || '',
    ord: Number(x.ord) || 0,
  };
}
function applyParts(snap) {
  const local = new Map(S.parts.map((p) => [p.id, p]));
  const next = snap.docs.map((d) =>
    partTimers.has(d.id) && local.has(d.id) ? local.get(d.id) : fromDoc(d)
  );
  next.sort((a, b) => a.ord - b.ord || a.id.localeCompare(b.id));
  const same = next.length === S.parts.length && next.every((p, i) => p.id === S.parts[i].id);
  S.parts = next;
  renderResults();
  renderJoin();
  if (inParts()) {
    if (!same) pendingParts = true; // não mexe na tela enquanto alguém digita
    S.parts.forEach((p) => meta(p.id));
  } else {
    renderParts();
  }
}
document.addEventListener('focusout', () =>
  setTimeout(() => {
    if (pendingParts && !inParts()) {
      pendingParts = false;
      renderParts();
    }
  }, 0)
);

async function checkAdmin(uid) {
  try {
    return (await getDoc(doc(db, 'admins', uid))).exists();
  } catch (e) {
    return false;
  }
}
async function loadDates() {
  try {
    dates = (await getDocs(collection(db, 'bolao'))).docs.map((d) => d.id).sort().reverse();
  } catch (e) {
    dates = [];
  }
}
/* Abre a data de hoje se já existir bolão; senão, o mais recente salvo; senão, hoje */
function pickDate() {
  const h = hoje();
  return dates.includes(h) || !dates.length ? h : dates[0];
}
function openDate(a) {
  flushAll();
  teardown();
  dia = String(a);
  S = blank();
  renderAll();
  unsubs = [onSnapshot(dayRef(), applyDay, onSnapErr), onSnapshot(partsCol(), applyParts, onSnapErr)];
}

/* ---------- Telas: login, barra, data ---------- */
function renderShell() {
  const logged = !!user;
  $('#setup').hidden = configured;
  $('#auth').hidden = !configured || logged;
  $('#bar').hidden = !logged;
  const inApp = logged && (isAdmin || approved);
  $('#app').hidden = !inApp;
  $('#pending').hidden = !(logged && !inApp);
  if (!logged) return;
  $('#who').textContent = user.displayName || user.email || '';
  $('#role').hidden = !isAdmin;
  document.querySelectorAll('[data-only="admin"]').forEach((el) => (el.hidden = !isAdmin));
  if (!inApp) return;

  if ($('#datesel').value !== dia) $('#datesel').value = isIso(dia) ? dia : '';
  $('#datelist').innerHTML =
    '<option value="">' +
    (dates.length ? 'Datas salvas (' + dates.length + ')…' : 'Nenhuma data salva ainda') +
    '</option>' +
    dates
      .map((d) => `<option value="${esc(d)}"${d === dia ? ' selected' : ''}>${esc(fmtData(d))}</option>`)
      .join('');

  const st = $('#status');
  const ready = S.loaded && S.exists;
  st.hidden = !ready;
  st.textContent = S.aberto ? 'Apostas abertas' : 'Apostas encerradas';
  st.className = 'badge ' + (S.aberto ? 'on' : 'off');
  $('#aberto').checked = !!S.aberto;
  $('#aberto').closest('.row').hidden = !(isAdmin && ready);

  $('#sections').hidden = !ready;
  $('#empty').hidden = ready;
  $('#emptytxt').textContent = !S.loaded
    ? 'Carregando…'
    : isAdmin
      ? `O bolão de ${fmtData(dia)} ainda não foi aberto.`
      : `O organizador ainda não abriu o bolão de ${fmtData(dia)}.`;
  $('#opendate').hidden = !(isAdmin && S.loaded && !S.exists);

  $('#conc').disabled = !isAdmin;
  $('#base').disabled = !isAdmin;
  renderJoin();
  $('#bimp').hidden = !(isAdmin && hasLocal());
}
const myPart = () => (user ? S.parts.find((p) => p.uid === user.uid) : null);
const myName = () => profileName || (user && user.displayName) || '';
/* Organizador: campo "jogos de outra pessoa". Demais: botão com o nome do cadastro. */
function renderJoin() {
  if (!user) return;
  const mine = myPart();
  $('#addrow').hidden = !isAdmin;
  $('#joinrow').hidden = isAdmin || !S.aberto || !!mine;
  $('#joinname').textContent = myName();
  $('#partsnote').textContent = isAdmin
    ? 'Como organizador, você edita os jogos de todos. Para lançar os jogos de outra pessoa, use o campo abaixo.'
    : !S.aberto
      ? 'Apostas encerradas: os jogos estão bloqueados para edição.'
      : mine
        ? 'Seus jogos estão no seu nome, marcado com "seu". Toque nele para digitar ou mudar os jogos. Os demais são só para consulta.'
        : 'Toque em "Cadastrar meus jogos" para começar. O nome usado é o do seu cadastro e não pode ser alterado.';
}
function renderDay() {
  renderShell();
  if (!S.exists) return;
  const typing = document.activeElement && document.activeElement.closest('#draw, #conc, #base, #prg');
  if (!typing) {
    renderDraw();
    renderPrices();
  }
  renderResults();
}
function renderAll() {
  ensurePr();
  renderShell();
  renderDraw();
  renderParts();
  renderPrices();
  renderResults();
}

/* ---------- Autenticação ---------- */
let mode = 'login';
function setMode(m) {
  mode = m;
  $('#authForm').dataset.mode = m;
  document
    .querySelectorAll('.tab')
    .forEach((t) => t.setAttribute('aria-selected', String(t.dataset.mode === m)));
  $('#asubmit').textContent = m === 'login' ? 'Entrar' : 'Criar conta';
  $('#apass').autocomplete = m === 'login' ? 'current-password' : 'new-password';
  $('#aerr').textContent = '';
  showPass(false);
}
/* Mostrar/ocultar senha */
const EYE =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.9 10.9 0 0 1 12 19C5 19 1 12 1 12a18.5 18.5 0 0 1 5.06-5.94M9.9 4.24A9.1 9.1 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19M14.12 14.12a3 3 0 1 1-4.24-4.24"/><path d="M1 1l22 22"/></svg>';
function showPass(on) {
  const i = $('#apass'),
    b = $('#apeek');
  i.type = on ? 'text' : 'password';
  b.innerHTML = on ? EYE_OFF : EYE;
  b.setAttribute('aria-pressed', String(on));
  b.setAttribute('aria-label', on ? 'Ocultar senha' : 'Mostrar senha');
  b.title = on ? 'Ocultar senha' : 'Mostrar senha';
}
async function submitAuth(ev) {
  ev.preventDefault();
  const email = $('#aemail').value.trim();
  const pass = $('#apass').value;
  const name = $('#aname').value.trim();
  const btn = $('#asubmit');
  $('#aerr').textContent = '';
  if (!email || !pass) {
    $('#aerr').textContent = 'Preencha e-mail e senha.';
    return;
  }
  if (mode === 'signup' && !name) {
    $('#aerr').textContent = 'Informe seu nome.';
    return;
  }
  btn.disabled = true;
  loginFresh = true;
  try {
    if (mode === 'login') {
      await signInWithEmailAndPassword(auth, email, pass);
    } else {
      signupName = name;
      const cred = await createUserWithEmailAndPassword(auth, email, pass);
      await updateProfile(cred.user, { displayName: name });
      renderShell();
    }
    $('#apass').value = '';
    showPass(false);
  } catch (e) {
    loginFresh = false;
    $('#aerr').textContent = erroMsg(e);
  } finally {
    btn.disabled = false;
  }
}
async function forgot() {
  const email = $('#aemail').value.trim();
  if (!email) {
    $('#aerr').textContent = 'Digite seu e-mail acima para receber o link de redefinição.';
    return;
  }
  try {
    await sendPasswordResetEmail(auth, email);
    $('#aerr').textContent = '';
    notify('Se este e-mail tiver cadastro, enviamos o link para redefinir a senha.');
  } catch (e) {
    $('#aerr').textContent = erroMsg(e);
  }
}

/* ---------- Aprovação de contas ---------- */
/* Cada conta nova cria usuarios/{uid} com aprovado=false; só o organizador aprova. */
async function watchProfile(u) {
  const ref = doc(db, 'usuarios', u.uid);
  try {
    if (!(await getDoc(ref)).exists()) {
      await setDoc(ref, {
        nome: String(u.displayName || signupName || '').slice(0, 60),
        email: u.email || '',
        aprovado: false,
        criadoEm: serverTimestamp(),
      });
    }
  } catch (e) {
    onSnapErr(e);
  }
  if (!user || user.uid !== u.uid) return;
  unsubProfile = onSnapshot(
    ref,
    (snap) => {
      if (!user || user.uid !== u.uid) return;
      profileName = snap.exists() ? String(snap.data().nome || '') : '';
      const ok = snap.exists() && snap.data().aprovado === true;
      if (ok && !approved) {
        approved = true;
        enterApp();
      } else if (!ok && approved) {
        approved = false;
        teardown();
        S = blank();
        renderAll();
      } else {
        renderShell();
      }
    },
    onSnapErr
  );
}
async function enterApp() {
  renderShell();
  await loadDates();
  openDate(pickDate());
}
function watchUsers() {
  unsubUsers = onSnapshot(
    collection(db, 'usuarios'),
    (snap) => {
      usersList = snap.docs.map((d) => {
        const x = d.data();
        return { id: d.id, nome: String(x.nome || ''), email: String(x.email || ''), aprovado: x.aprovado === true };
      });
      renderUsers();
    },
    onSnapErr
  );
}
function renderUsers() {
  if (!isAdmin || !user) return;
  const list = usersList
    .filter((u) => u.id !== user.uid)
    .sort((a, b) => a.aprovado - b.aprovado || a.nome.localeCompare(b.nome, 'pt'));
  const pend = list.filter((u) => !u.aprovado).length;
  const badge = $('#pendcount');
  badge.textContent = pend ? pend + ' aguardando aprovação' : list.length + ' conta(s)';
  badge.className = 'badge ' + (pend ? 'off' : 'on');
  if (pend > lastPend) $('#usersdet').open = true;
  lastPend = pend;
  $('#userlist').innerHTML =
    list
      .map(
        (u) =>
          `<div class="urow"><div class="uinfo"><b>${esc(u.nome) || '(sem nome)'}</b><div class="mu">${esc(u.email)}</div></div><span class="badge ${u.aprovado ? 'on' : 'off'}">${u.aprovado ? 'Aprovada' : 'Pendente'}</span><button class="b${u.aprovado ? '' : ' p'}" onclick="aprovarUsuario('${esc(u.id)}',${!u.aprovado})">${u.aprovado ? 'Bloquear' : 'Aprovar'}</button></div>`
      )
      .join('') || '<p class="mu" style="margin:0">Nenhuma conta criada ainda.</p>';
}
function aprovarUsuario(id, ok) {
  if (!isAdmin) return;
  track(setDoc(doc(db, 'usuarios', id), { aprovado: !!ok, decididoEm: serverTimestamp() }, { merge: true }));
}

/* ---------- Valores ---------- */
function prDefault(base) {
  const b = pn(base),
    pr = {};
  for (let n = 6; n <= 20; n++) pr[n] = (b * C(n, 6)).toFixed(2).replace('.', ',');
  return pr;
}
function ensurePr() {
  if (!S.pr) S.pr = prDefault(S.base);
}
function autoPr() {
  if (!isAdmin) return;
  S.pr = prDefault(S.base);
  touchDay();
  renderPrices();
  renderResults();
}
function renderPrices() {
  ensurePr();
  const dis = isAdmin ? '' : ' disabled';
  $('#base').value = S.base;
  $('#prg').innerHTML = Array.from({ length: 15 }, (_, i) => i + 6)
    .map(
      (n) =>
        `<label>${n} dezenas<input inputmode="decimal"${dis} value="${esc(S.pr[n] == null ? '' : S.pr[n])}" oninput="setPr(${n},this.value)"></label>`
    )
    .join('');
}

/* ---------- Jogos ---------- */
/* Lê um jogo por linha; válido = 6 a 20 dezenas distintas entre 1 e 60 */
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

/* Sorteio */
function renderDraw() {
  $('#conc').value = S.conc || '';
  const dis = isAdmin ? '' : ' disabled';
  $('#draw').innerHTML = S.draw
    .map(
      (v, i) =>
        `<input type="number" min="1" max="60" inputmode="numeric"${dis} aria-label="Dezena ${i + 1}" value="${v == null ? '' : v}" oninput="sd(${i},this)">`
    )
    .join('');
  dupMark();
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

/* Resultados */
function renderResults() {
  const d = dset();
  const mine = user ? user.uid : null;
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
        `<details class="rw" data-n="${esc(r.p.n)}"${openN.has(r.p.n) ? ' open' : ''}><summary><span class="pos">${i + 1}º</span><span class="nm">${esc(r.p.n) || '(sem nome)'}${mine && r.p.uid === mine ? '<span class="own">seu</span>' : ''}</span><span class="chips">${r.gs.map((x) => `<i class="h h${x.h}" title="Jogo ${x.k} · ${x.g.length} dezenas">${x.h}</i>`).join('') || '<em class="mu">sem jogos válidos</em>'}</span><span class="bt" title="Melhor jogo">${r.best}</span><span class="mu" title="Custo dos jogos" style="min-width:84px;text-align:right">${fmt(r.cost)}</span></summary><div class="gm">${r.gs.map((x) => `<div><small>J${x.k}</small>${x.g.map((n) => `<span class="n${d.has(n) ? ' hit' : ''}">${pad(n)}</span>`).join('')} <b>${x.h}</b>${x.g.length > 6 ? ` <span class="mu">(${x.g.length} dezenas)</span>` : ''} <span class="mu">· ${fmt(x.cost)}</span></div>`).join('')}</div></details>`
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

/* Edição de participantes (sempre por id, nunca por posição na lista) */
function renderParts(openId) {
  const openSet = new Set(
    [...document.querySelectorAll('#parts details[open]')].map((e) => e.dataset.id)
  );
  if (openId) openSet.add(openId);
  const mine = user ? user.uid : null;
  $('#parts').innerHTML = S.parts
    .map((p) => {
      const dis = canPart(p) ? '' : ' disabled';
      const disN = isAdmin && canPart(p) ? '' : ' disabled title="O nome vem do cadastro da conta"';
      return `<details class="pe" data-id="${p.id}"${openSet.has(p.id) ? ' open' : ''}><summary><b id="s${p.id}">${esc(p.n) || '(sem nome)'}</b>${mine && p.uid === mine ? '<span class="own">seu</span>' : ''}<span class="mu" id="m${p.id}"></span></summary><div class="pb"><div class="row"><input${disN} maxlength="60" value="${esc(p.n)}" oninput="ed('${p.id}','n',this.value)" placeholder="Nome" style="flex:1;min-width:160px"><label class="ck"><input type="checkbox"${dis}${p.on ? ' checked' : ''} onchange="ed('${p.id}','on',this.checked)"> participa do bolão</label></div><textarea${dis} maxlength="5000" rows="${Math.max(3, parse(p.t).length + 1)}" oninput="ed('${p.id}','t',this.value)" placeholder="Um jogo por linha (6 a 20 dezenas), ex.: 05 13 22 24 39 51">${esc(p.t)}</textarea><div class="er" id="e${p.id}"></div><div><button class="b"${dis} onclick="arm('r${p.id}',this,()=>rm('${p.id}'),'Remover participante')">Remover participante</button></div></div></details>`;
    })
    .join('');
  S.parts.forEach((p) => meta(p.id));
}
function meta(id) {
  const p = byId(id),
    m = $('#m' + id),
    e = $('#e' + id);
  if (!p || !m || !e) return;
  const ps = parse(p.t),
    bad = ps.filter((x) => !x.ok);
  m.textContent = ' · ' + (ps.length - bad.length) + ' jogo(s)' + (p.on ? '' : ' · fora do bolão');
  e.textContent = bad.length
    ? 'Jogo(s) inválido(s): ' +
      bad.map((x) => 'J' + x.k).join(', ') +
      ' (use de 6 a 20 dezenas diferentes, entre 1 e 60)'
    : '';
}

/* ---------- Ações chamadas pelo HTML ---------- */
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
function setConc(v) {
  if (!isAdmin) return;
  S.conc = v;
  touchDay();
}
function setBase(v) {
  if (!isAdmin) return;
  S.base = v;
  touchDay();
}
function setPr(n, v) {
  if (!isAdmin) return;
  ensurePr();
  S.pr[n] = v;
  touchDay();
  renderResults();
}
function sd(i, el) {
  if (!isAdmin) return;
  const v = parseInt(el.value, 10);
  S.draw[i] = Number.isInteger(v) && v >= 1 && v <= 60 ? v : null;
  dupMark();
  touchDay();
  renderResults();
}
function rnd() {
  if (!isAdmin) return;
  const s = new Set();
  while (s.size < 6) s.add(1 + Math.floor(Math.random() * 60));
  S.draw = [...s].sort((a, b) => a - b);
  touchDay();
  renderDraw();
  renderResults();
}
function clr() {
  if (!isAdmin) return;
  S.draw = [null, null, null, null, null, null];
  touchDay();
  renderDraw();
  renderResults();
}
function ed(id, f, v) {
  const p = byId(id);
  if (!p || !canPart(p)) return;
  if (f === 'n' && !isAdmin) return;
  p[f] = v;
  if (f === 'n') $('#s' + id).textContent = v || '(sem nome)';
  touchPart(p);
  meta(id);
  renderResults();
}
function add() {
  if (!isAdmin) return;
  const el = $('#newn'),
    n = el.value.trim();
  if (!n) {
    el.focus();
    return;
  }
  const ref = doc(partsCol());
  const p = { id: ref.id, n, on: true, t: '', uid: user.uid, ord: Date.now() };
  S.parts.push(p);
  el.value = '';
  renderParts(p.id);
  renderResults();
  writePart(p.id);
}
/* Participante comum: o documento tem o mesmo id da conta (um por pessoa em cada data) e o nome do cadastro */
function join() {
  if (!user || isAdmin || !S.aberto || myPart()) return;
  const n = myName().trim();
  if (!n) {
    notify('Seu cadastro está sem nome. Fale com o organizador.', true);
    return;
  }
  const p = { id: user.uid, n, on: true, t: '', uid: user.uid, ord: Date.now() };
  S.parts.push(p);
  renderParts(p.id);
  renderResults();
  renderJoin();
  writePart(p.id);
}
function rm(id) {
  const p = byId(id);
  if (!p || !canPart(p)) return;
  clearTimeout(partTimers.get(id));
  partTimers.delete(id);
  S.parts = S.parts.filter((x) => x.id !== id);
  renderParts();
  renderResults();
  renderJoin();
  track(deleteDoc(doc(partsCol(), id)));
}

/* ---------- Datas ---------- */
function trocarData(v) {
  if (isIso(v) && v !== dia) openDate(v);
  else renderShell();
}
async function abrirData() {
  if (!isAdmin) return;
  let src = lastPrices;
  if (!src && dates.length) {
    try {
      const d = (await getDoc(doc(db, 'bolao', dates[0]))).data() || {};
      src = { base: String(d.base || '6,00'), pr: d.pr || null };
    } catch (e) {
      src = null;
    }
  }
  const base = src ? src.base : '6,00';
  const pr = src && src.pr ? src.pr : prDefault(base);
  await track(
    setDoc(dayRef(), {
      conc: '',
      draw: [null, null, null, null, null, null],
      base,
      pr,
      aberto: true,
      criadoEm: serverTimestamp(),
      atualizadoEm: serverTimestamp(),
    })
  );
  if (!dates.includes(dia)) dates = [...dates, dia].sort().reverse();
  renderShell();
}
function setAberto(v) {
  if (!isAdmin) return;
  S.aberto = v;
  touchDay();
  renderShell();
  renderParts();
}

/* ---------- Histórico e backup ---------- */
const BAD = new Error('Texto de backup inválido.');
const stateForBackup = () => ({
  conc: S.conc,
  draw: S.draw,
  parts: S.parts.map(({ n, on, t }) => ({ n, on, t })),
  base: S.base,
  pr: S.pr,
});
function normalize(o) {
  if (!o || !Array.isArray(o.parts)) throw BAD;
  const dr = (Array.isArray(o.draw) ? o.draw : []).slice(0, 6);
  while (dr.length < 6) dr.push(null);
  return {
    conc: String(o.conc || ''),
    draw: dr.map((n) => (Number.isInteger(n) && n >= 1 && n <= 60 ? n : null)),
    parts: o.parts.map((p) => ({
      n: String(p.n || '').slice(0, 60),
      on: p.on !== false,
      t: String(p.t || ''),
    })),
    base: String(o.base || '6,00'),
    pr: o.pr && typeof o.pr === 'object' ? o.pr : null,
  };
}
function download(name, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function baixarDia() {
  download(`bolao-mega-${dia}.json`, {
    data: dia,
    ...stateForBackup(),
    exportadoEm: new Date().toISOString(),
  });
}
async function baixarTudo() {
  try {
    const out = { versao: 1, exportadoEm: new Date().toISOString(), datas: {} };
    const list = [...new Set([...dates, ...(S.exists ? [dia] : [])])].sort();
    for (const y of list) {
      const [ys, ps] = await Promise.all([
        getDoc(doc(db, 'bolao', y)),
        getDocs(collection(db, 'bolao', y, 'participantes')),
      ]);
      const d = ys.exists() ? ys.data() : {};
      out.datas[y] = {
        conc: d.conc || '',
        draw: d.draw || [],
        base: d.base || '',
        pr: d.pr || null,
        aberto: d.aberto !== false,
        parts: ps.docs
          .map(fromDoc)
          .sort((a, b) => a.ord - b.ord)
          .map(({ n, on, t }) => ({ n, on, t })),
      };
    }
    download('bolao-mega-historico-completo.json', out);
  } catch (e) {
    notify(erroMsg(e), true);
  }
}
function bk() {
  $('#bkt').value = JSON.stringify(stateForBackup());
  $('#bkt').select();
  notify('Backup gerado. Copie o texto e guarde em local seguro.');
}
function lerArquivo(input) {
  const f = input.files && input.files[0];
  if (!f) return;
  const r = new FileReader();
  r.onload = () => {
    $('#bkt').value = String(r.result || '');
    notify('Arquivo carregado. Clique em "Restaurar do texto" para aplicar.');
  };
  r.readAsText(f);
  input.value = '';
}
async function importState(st) {
  if (!isAdmin) return;
  if (S.parts.length + st.parts.length + 1 > 500) throw new Error('Participantes demais para importar de uma vez.');
  const batch = writeBatch(db);
  S.parts.forEach((p) => {
    clearTimeout(partTimers.get(p.id));
    partTimers.delete(p.id);
    batch.delete(doc(partsCol(), p.id));
  });
  const stamp = Date.now();
  st.parts.forEach((p, i) =>
    batch.set(doc(partsCol()), {
      n: p.n,
      on: p.on,
      t: p.t,
      uid: user.uid,
      ord: stamp + i,
      atualizadoEm: serverTimestamp(),
    })
  );
  const y = {
    conc: st.conc,
    draw: st.draw,
    base: st.base,
    pr: st.pr || prDefault(st.base),
    aberto: S.exists ? S.aberto : true,
    atualizadoEm: serverTimestamp(),
  };
  if (!S.exists) y.criadoEm = serverTimestamp();
  batch.set(dayRef(), y, { merge: true });
  dayDirty = false;
  await track(batch.commit());
  if (!dates.includes(dia)) dates = [...dates, dia].sort().reverse();
}
async function rs() {
  if (!isAdmin) return;
  try {
    await importState(normalize(JSON.parse($('#bkt').value)));
    notify('Backup restaurado com sucesso.');
  } catch (e) {
    notify(e === BAD || e instanceof SyntaxError ? BAD.message : erroMsg(e), true);
  }
}
function readLocal() {
  try {
    const o = JSON.parse(localStorage.getItem(LOCAL_KEY) || 'null');
    return o && Array.isArray(o.parts) && o.parts.length ? o : null;
  } catch (e) {
    return null;
  }
}
const hasLocal = () => !!readLocal();
async function importarLocal() {
  const o = readLocal();
  if (!o) return;
  try {
    await importState(normalize(o));
    notify('Dados antigos importados para ' + fmtData(dia) + '.');
  } catch (e) {
    notify(erroMsg(e), true);
  }
}
async function orig() {
  if (!isAdmin) return;
  const batch = writeBatch(db);
  S.parts.forEach((p) => batch.delete(doc(partsCol(), p.id)));
  batch.set(
    dayRef(),
    { conc: '', draw: [null, null, null, null, null, null], atualizadoEm: serverTimestamp() },
    { merge: true }
  );
  dayDirty = false;
  await track(batch.commit());
  notify('Bolão de ' + fmtData(dia) + ' zerado.');
}

expose({
  arm, join, setConc, setBase, setPr, sd, rnd, clr, ed, add, rm, autoPr, renderResults,
  aprovarUsuario, baixarDia, baixarTudo, bk, rs, lerArquivo, importarLocal, orig,
});

/* ---------- Saída automática por inatividade ----------
   A hora da última atividade fica no localStorage (vale para todas as abas). Com o navegador
   minimizado ou o celular bloqueado os relógios da página podem parar, então a conferência
   também roda assim que a pessoa volta para a aba e quando a página é aberta de novo. */
const INATIVIDADE_MIN = 15; // minutos sem mexer no site até sair sozinho
const AVISO_SEG = 60; // o aviso com contagem aparece neste tempo antes de sair
const IDLE_KEY = 'bolao_ultima_atividade';
const LIMITE = INATIVIDADE_MIN * 60000;
let lastAct = Date.now();
let idleTick = null;
let loginFresh = false;
const readAct = () => {
  try {
    return Number(localStorage.getItem(IDLE_KEY)) || 0;
  } catch (e) {
    return 0;
  }
};
const lastActivity = () => Math.max(lastAct, readAct());
function markActivity(force) {
  const now = Date.now();
  if (!force) {
    if (now - lastAct < 1000) return;
    if (user && now - lastActivity() >= LIMITE) {
      checkIdle(); // já passou do limite: o movimento ao voltar não "ressuscita" a sessão
      return;
    }
  }
  lastAct = now;
  try {
    localStorage.setItem(IDLE_KEY, String(now));
  } catch (e) {}
  hideIdleWarn();
}
function showIdleWarn(left) {
  const box = $('#idlebox');
  $('#idlesec').textContent = left;
  if (box.hidden) {
    box.hidden = false;
    $('#idlebtn').focus();
  }
}
function hideIdleWarn() {
  const box = $('#idlebox');
  if (box && !box.hidden) box.hidden = true;
}
function checkIdle() {
  if (!user) return;
  const idle = Date.now() - lastActivity();
  if (idle >= LIMITE) {
    sairPorInatividade();
    return;
  }
  const left = Math.ceil((LIMITE - idle) / 1000);
  if (left <= AVISO_SEG) showIdleWarn(left);
  else hideIdleWarn();
}
function clearIdle() {
  clearInterval(idleTick);
  idleTick = null;
  hideIdleWarn();
}
function startIdle() {
  clearIdle();
  idleTick = setInterval(checkIdle, 1000);
}
async function sairPorInatividade() {
  clearIdle();
  flushAll();
  try {
    localStorage.removeItem(IDLE_KEY);
  } catch (e) {}
  await signOut(auth);
  $('#aerr').textContent = 'Você foi desconectado por inatividade. Entre novamente.';
}
['pointerdown', 'keydown', 'touchstart', 'wheel', 'scroll', 'input', 'mousemove'].forEach((ev) =>
  window.addEventListener(ev, () => markActivity(false), { passive: true, capture: true })
);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) checkIdle();
});
window.addEventListener('focus', checkIdle);
window.addEventListener('pageshow', checkIdle);

/* ---------- Início ---------- */
$('#datesel').addEventListener('change', (e) => trocarData(e.target.value));
$('#datelist').addEventListener('change', (e) => {
  if (e.target.value) {
    $('#datesel').value = e.target.value;
    trocarData(e.target.value);
  }
});
$('#opendate').addEventListener('click', abrirData);
$('#aberto').addEventListener('change', (e) => setAberto(e.target.checked));
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => setMode(t.dataset.mode)));

if (!configured) {
  renderShell();
} else {
  $('#authForm').addEventListener('submit', submitAuth);
  $('#aforgot').addEventListener('click', forgot);
  $('#apeek').addEventListener('click', () => showPass($('#apass').type === 'password'));
  showPass(false);
  $('#idlebtn').addEventListener('click', () => markActivity(true));
  $('#logout').addEventListener('click', async () => {
    flushAll();
    clearIdle();
    try {
      localStorage.removeItem(IDLE_KEY);
    } catch (e) {}
    await signOut(auth);
  });
  onAuthStateChanged(auth, async (u) => {
    if (unsubProfile) unsubProfile();
    if (unsubUsers) unsubUsers();
    unsubProfile = unsubUsers = null;
    teardown();
    user = u;
    isAdmin = false;
    approved = false;
    profileName = '';
    usersList = [];
    lastPend = 0;
    if (!u) {
      clearIdle();
      S = blank();
      dates = [];
      renderAll();
      return;
    }
    if (loginFresh) {
      loginFresh = false;
      markActivity(true);
    } else if (!readAct()) {
      markActivity(true);
    } else if (Date.now() - readAct() >= LIMITE) {
      await sairPorInatividade(); // sessão antiga que o navegador guardou: não deixa entrar direto
      return;
    }
    startIdle();
    const admin = await checkAdmin(u.uid);
    if (!user || user.uid !== u.uid) return;
    isAdmin = admin;
    if (isAdmin) {
      approved = true;
      watchUsers();
      await enterApp();
    } else {
      S = blank();
      renderShell();
      watchProfile(u);
    }
  });
}
