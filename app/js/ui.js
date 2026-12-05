// Kleine DOM-Helfer, Dialoge, Hinweise und Router (ohne Framework).

// replaceChildren/append/prepend sollen leere Werte (null/false) überspringen statt „null“ anzuzeigen.
for (const name of ['replaceChildren', 'append', 'prepend']) {
  const orig = Element.prototype[name];
  Element.prototype[name] = function (...nodes) {
    return orig.apply(this, nodes.flat(Infinity).filter((n) => n != null && n !== false));
  };
}
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') { for (const [sk, sv] of Object.entries(v)) if (sv != null) el.style.setProperty(sk.startsWith('--') ? sk : sk.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()), sv); }
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'html') el.innerHTML = v;
      else if (k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  append(el, children);
  return el;
}
function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}
export const $ = (sel, root = document) => root.querySelector(sel);

export function toast(msg, type = 'info', ms = 3500) {
  let box = $('#toasts');
  if (!box) { box = h('div', { id: 'toasts', 'aria-live': 'polite' }); document.body.append(box); }
  const t = h('div', { class: `toast ${type}` }, msg);
  box.append(t);
  setTimeout(() => t.classList.add('out'), ms);
  setTimeout(() => t.remove(), ms + 400);
}

export function showError(e) {
  console.error(e);
  toast(e?.message || String(e), 'error', 5000);
}

/** Modaler Dialog. build(close) liefert den Inhalt; Rückgabe ist ein Promise mit dem close-Wert. */
export function modal(build, { wide = false } = {}) {
  return new Promise((resolve) => {
    const back = h('div', { class: 'modal-back' });
    const close = (v) => { back.remove(); document.body.classList.remove('modal-open'); resolve(v); };
    const box = h('div', { class: `modal ${wide ? 'wide' : ''}`, role: 'dialog', 'aria-modal': 'true' });
    back.addEventListener('click', (e) => { if (e.target === back) close(undefined); });
    box.append(build(close));
    back.append(box);
    document.body.append(back);
    document.body.classList.add('modal-open');
    box.querySelector('input,textarea,select')?.focus();
  });
}

export function confirmDialog(text, { ok = 'OK', cancel = 'Abbrechen', danger = false } = {}) {
  return modal((close) => h('div', null,
    h('p', { class: 'modal-text' }, text),
    h('div', { class: 'row end' },
      h('button', { class: 'btn ghost', onclick: () => close(false) }, cancel),
      h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, onclick: () => close(true) }, ok))));
}

/** Eingabedialog für Begründungen u. Ä. */
export function promptDialog(title, { label = '', value = '', ok = 'Speichern', multiline = true, min = 3 } = {}) {
  return modal((close) => {
    const input = multiline ? h('textarea', { rows: 3, maxlength: 500 }, value) : h('input', { value, maxlength: 200 });
    const submit = () => {
      if (input.value.trim().length < min) { input.classList.add('invalid'); input.focus(); return; }
      close(input.value.trim());
    };
    return h('div', null,
      h('h3', null, title),
      label && h('label', { class: 'lbl' }, label), input,
      h('div', { class: 'row end' },
        h('button', { class: 'btn ghost', onclick: () => close(null) }, 'Abbrechen'),
        h('button', { class: 'btn primary', onclick: submit }, ok)));
  });
}

/** Sperrt einen Knopf während der Ausführung (Schutz gegen Doppelklicks) */
export function busy(btn, fn) {
  return async (...args) => {
    if (btn.disabled) return;
    btn.disabled = true; btn.classList.add('busy');
    try { return await fn(...args); } catch (e) { showError(e); } finally { btn.disabled = false; btn.classList.remove('busy'); }
  };
}
export function action(label, fn, cls = 'btn primary', extra = {}) {
  const b = h('button', { class: cls, type: 'button', ...extra }, label);
  b.addEventListener('click', busy(b, fn));
  return b;
}

export function field(label, input, hint) {
  return h('label', { class: 'field' }, h('span', { class: 'lbl' }, label), input, hint && h('small', { class: 'hint' }, hint));
}

export function select(options, value, attrs = {}) {
  return h('select', attrs, options.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
}

export function badge(text, cls = '') { return h('span', { class: `badge ${cls}` }, text); }

export function empty(text) { return h('div', { class: 'empty' }, text); }

export function loading() { return h('div', { class: 'loading' }, h('div', { class: 'spinner' }), 'Lädt …'); }

// --- Router -------------------------------------------------------------
const routes = [];
let notFound = null;
export function route(pattern, handler) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ re, keys, handler });
}
export function fallback(handler) { notFound = handler; }
export function clearRoutes() { routes.length = 0; notFound = null; }
export function go(hash) { if (location.hash === hash) dispatch(); else location.hash = hash; }
export function currentPath() { return (location.hash || '#/').slice(1).split('?')[0] || '/'; }
export function query() { return new URLSearchParams((location.hash.split('?')[1]) ?? ''); }
export async function dispatch() {
  const path = currentPath();
  for (const r of routes) {
    const m = path.match(r.re);
    if (m) {
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      return r.handler(params);
    }
  }
  return notFound?.();
}
window.addEventListener('hashchange', () => dispatch());
