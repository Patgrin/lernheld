// Lernheld – Einstieg: Anmeldung, Rollen, Navigation.
import { sb, call, childEmail, clearUrlCache, syncServerTime } from './api.js';
import { h, route, fallback, clearRoutes, dispatch, go, toast, showError, field, action, confirmDialog, currentPath } from './ui.js';
import { kvGet, kvSet, clearAll } from './store.js';
import { initSession, flush } from './session.js';
import { state, loadBase, installHelp } from './views/common.js';
import * as child from './views/child.js';
import * as parent from './views/parent.js';

export const APP_VERSION = '1.0.0';
const root = document.getElementById('app');
let cleanup = null;

// ---------------------------------------------------------------------------
async function boot() {
  registerSW();
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return showLogin();
  const uid = session.user.id;
  let who = null;
  try { who = await call('whoami'); if (who) await kvSet(`who:${uid}`, who); }
  catch (e) { if (e.network) who = await kvGet(`who:${uid}`); else if (e.hint === 'AUTH') return logout(); else throw e; }
  if (!who) {
    if (session.user.email?.endsWith('.invalid')) { toast('Dieses Kinderkonto ist keiner Familie zugeordnet.', 'error'); return logout(); }
    return showFamilySetup();
  }
  state.me = who.member; state.family = who.family;
  try { await loadBase(); await kvSet(`base:${uid}`, { s: state.subjects, m: state.members, r: state.rule }); }
  catch (e) {
    const b = await kvGet(`base:${uid}`);
    if (!e.network || !b) throw e;
    state.subjects = b.s; state.members = b.m; state.rule = b.r;
  }
  syncServerTime();
  initSession(uid);
  if (state.me.role === 'child') flush();
  showApp();
}

// ---------------------------------------------------------------------------
function showLogin() {
  let mode = 'child';
  const box = h('div', { class: 'login card' });
  const render = () => {
    const tabs = h('div', { class: 'tabs' },
      [['child', 'Ich bin das Kind'], ['parent', 'Eltern'], ['new', 'Neu einrichten']].map(([k, l]) =>
        h('button', { class: mode === k ? 'on' : '', onclick: () => { mode = k; render(); } }, l)));
    let form;
    if (mode === 'child') {
      const user = h('input', { autocapitalize: 'none', autocomplete: 'username', placeholder: 'Benutzername' });
      const pw = h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Passwort' });
      form = h('form', { onsubmit: (e) => e.preventDefault() }, field('Benutzername', user), field('Passwort', pw),
        action('Los geht’s!', async () => {
          const { error } = await sb.auth.signInWithPassword({ email: childEmail(user.value), password: pw.value });
          if (error) throw new Error(/invalid/i.test(error.message) ? 'Benutzername oder Passwort stimmt nicht.' : error.message);
          location.reload();
        }, 'btn primary big', { type: 'submit' }),
        h('p', { class: 'muted small' }, 'Kein Konto? Deine Eltern legen es im Elternbereich an.'));
    } else if (mode === 'parent') {
      const email = h('input', { type: 'email', autocomplete: 'email', placeholder: 'E-Mail' });
      const pw = h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Passwort' });
      form = h('form', { onsubmit: (e) => e.preventDefault() }, field('E-Mail', email), field('Passwort', pw),
        action('Anmelden', async () => {
          const { error } = await sb.auth.signInWithPassword({ email: email.value.trim(), password: pw.value });
          if (error) throw new Error(/invalid/i.test(error.message) ? 'E-Mail oder Passwort stimmt nicht.' : error.message);
          location.reload();
        }, 'btn primary big', { type: 'submit' }));
    } else {
      const email = h('input', { type: 'email', autocomplete: 'email' });
      const pw = h('input', { type: 'password', autocomplete: 'new-password', minlength: 8 });
      form = h('form', { onsubmit: (e) => e.preventDefault() },
        h('p', { class: 'muted' }, 'Für Eltern: Familie anlegen. Danach legst du das Kinderkonto an (ohne E-Mail).'),
        field('E-Mail (Elternteil)', email), field('Passwort (mind. 8 Zeichen)', pw),
        action('Konto erstellen', async () => {
          if (pw.value.length < 8) throw new Error('Passwort: mindestens 8 Zeichen.');
          const { data, error } = await sb.auth.signUp({ email: email.value.trim(), password: pw.value });
          if (error) throw error;
          if (!data.session) { toast('Bitte bestätige deine E-Mail-Adresse und melde dich dann an.', 'info', 8000); mode = 'parent'; render(); return; }
          location.reload();
        }, 'btn primary big', { type: 'submit' }));
    }
    box.replaceChildren(h('div', { class: 'logo' }, h('img', { src: 'icons/icon-192.png', alt: '' }), h('h1', null, 'Lernheld')), tabs, form);
  };
  render();
  root.replaceChildren(h('main', { class: 'center-page' }, box, installHelp()));
}

function showFamilySetup() {
  const fname = h('input', { value: 'Familie', maxlength: 80 });
  const name = h('input', { placeholder: 'z. B. Mama, Papa, Vorname', maxlength: 40 });
  root.replaceChildren(h('main', { class: 'center-page' }, h('div', { class: 'card login' },
    h('h1', null, 'Familie einrichten'),
    field('Name der Familie', fname), field('Dein Name (so sieht dich das Kind)', name),
    action('Weiter', async () => {
      if (!name.value.trim()) throw new Error('Bitte deinen Namen angeben.');
      await call('create_family', { p_family_name: fname.value, p_display_name: name.value });
      location.hash = '#/verwaltung'; location.reload();
    }, 'btn primary big'),
    h('button', { class: 'btn ghost', onclick: logout }, 'Abmelden'))));
}

// ---------------------------------------------------------------------------
function showApp() {
  const isChild = state.me.role === 'child';
  const view = h('main', { id: 'view', class: 'view' });
  const nav = h('nav', { class: 'tabbar' });
  const items = isChild
    ? [['#/', '🏠', 'Start'], ['#/termine', '📅', 'Termine'], ['#/verlauf', '📚', 'Verlauf'], ['#/leistungen', '🏆', 'Leistungen'], ['#/konto', '💰', 'Konto']]
    : [['#/', '✅', 'Prüfen'], ['#/auszahlungen', '💶', 'Auszahlung'], ['#/termine', '📅', 'Termine'], ['#/buchungen', '📒', 'Buchungen'], ['#/uebersicht', '📊', 'Übersicht'], ['#/verwaltung', '⚙️', 'Mehr']];
  nav.replaceChildren(...items.map(([href, ico, label]) => h('a', { href, 'data-path': href.slice(1) }, h('span', { class: 'ico' }, ico), h('span', null, label))));
  const net = h('span', { class: 'net' });
  const updNet = () => { net.textContent = navigator.onLine ? '' : 'offline'; net.classList.toggle('off', !navigator.onLine); };
  window.addEventListener('online', updNet); window.addEventListener('offline', updNet); updNet();
  const header = h('header', { class: 'topbar' },
    h('a', { class: 'brand', href: '#/' }, h('img', { src: 'icons/icon-192.png', alt: '' }), 'Lernheld'),
    net,
    h('span', { class: 'who' }, state.me.display_name),
    h('button', { class: 'mini', title: 'Abmelden', onclick: async () => { if (await confirmDialog('Abmelden? Lokale Daten dieses Kontos werden vom Gerät entfernt.', { ok: 'Abmelden' })) logout(); } }, '⎋'));
  root.replaceChildren(header, view, nav);
  document.body.classList.toggle('parent-mode', !isChild);

  const mount = (fn) => async (params) => {
    if (cleanup) { try { cleanup(); } catch { /* */ } cleanup = null; }
    const path = currentPath();
    for (const a of nav.querySelectorAll('a')) a.classList.toggle('on', a.dataset.path === path || (a.dataset.path !== '/' && path.startsWith(a.dataset.path.slice(0, -2))));
    view.replaceChildren(h('div', { class: 'loading' }, h('div', { class: 'spinner' })));
    window.scrollTo(0, 0);
    try {
      const c = await fn(view, params);
      if (typeof c === 'function') cleanup = c;
    } catch (e) {
      console.error(e);
      view.replaceChildren(h('section', { class: 'card warn' }, h('b', null, e.network ? 'Keine Verbindung.' : 'Fehler: '), e.network ? ' Diese Ansicht braucht eine Internetverbindung. Eine laufende Lerneinheit bleibt auf dem Gerät gespeichert.' : e.message,
        h('div', null, h('button', { class: 'btn primary', onclick: () => dispatch() }, 'Erneut versuchen'))));
      if (e.hint === 'AUTH') logout();
    }
  };

  clearRoutes();
  if (isChild) {
    route('/', mount(child.childHome));
    route('/einheit/:id', mount(child.childSession));
    route('/verlauf', mount(child.childHistory));
    route('/termine', mount((v) => child.calendarView(v)));
    route('/termin/:id', mount((v, p) => child.examPage(v, p)));
    route('/leistungen', mount(child.childAchievements));
    route('/leistung/:id', mount(child.achievementForm));
    route('/konto', mount(child.childWallet));
  } else {
    route('/', mount(parent.parentReview));
    route('/auszahlungen', mount(parent.parentPayouts));
    route('/buchungen', mount(parent.parentLedger));
    route('/termine', mount(parent.parentCalendar));
    route('/termin/:id', mount(parent.parentExam));
    route('/uebersicht', mount(parent.parentOverview));
    route('/verwaltung', mount((v) => parent.parentAdmin(v, { onLogout: logout })));
  }
  fallback(() => go('#/'));
  dispatch();
}

// ---------------------------------------------------------------------------
async function logout() {
  try { await sb.auth.signOut(); } catch { /* offline */ }
  // sensible lokale Daten des bisherigen Kontos entfernen
  try { await clearAll(); } catch { /* */ }
  for (const k of Object.keys(localStorage)) if (k.startsWith('lh-') || k.startsWith('lernheld') || k.startsWith('sb-')) localStorage.removeItem(k);
  sessionStorage.clear();
  clearUrlCache();
  location.hash = '#/';
  location.reload();
}

function registerSW() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw?.addEventListener('statechange', () => {
        if (nw.state === 'activated' && hadController) toast('Neue Version geladen. Laufende Lerneinheiten bleiben erhalten.');
      });
    });
  }).catch((e) => console.warn('SW', e));
}

sb.auth.onAuthStateChange((event) => { if (event === 'SIGNED_OUT' && state.me) location.reload(); });
boot().catch((e) => { showError(e); root.replaceChildren(h('main', { class: 'center-page' }, h('div', { class: 'card warn' }, 'Start fehlgeschlagen: ', e.message, h('button', { class: 'btn primary', onclick: () => location.reload() }, 'Neu laden')))); });
