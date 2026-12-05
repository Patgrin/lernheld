// Gemeinsame Bausteine für Kinder- und Elternansicht.
import { h, modal, badge, toast, showError } from '../ui.js';
import { signedUrls, sb, rows } from '../api.js';
import { STATUS_LABEL, FLAG_LABEL, KIND_LABEL, euro, fmtPoints, duration } from '../lib/points.js';
import { fmtDate } from '../lib/dates.js';

export const state = {
  me: null, family: null, subjects: [], members: [], rule: null,
};

export function subjectById(id) { return state.subjects.find((s) => s.id === id); }
export function memberName(id) { return state.members.find((m) => m.user_id === id)?.display_name ?? '–'; }
export function children() { return state.members.filter((m) => m.role === 'child'); }

export async function loadBase() {
  const [subjects, members, rules] = await Promise.all([
    rows(sb.from('subjects').select('*').order('sort').order('name')),
    rows(sb.from('members').select('*').order('created_at')),
    rows(sb.from('reward_rules').select('*').order('version', { ascending: false }).limit(1)),
  ]);
  state.subjects = subjects; state.members = members; state.rule = rules[0] ?? null;
}

export function subjectChip(id) {
  const s = subjectById(id);
  return h('span', { class: 'chip', style: { '--c': s?.color ?? '#888' } }, s?.code ?? '?');
}

export function statusBadge(status) {
  return badge(STATUS_LABEL[status] ?? status, `st-${status}`);
}

export function flagBadges(flags = []) {
  return flags.map((f) => badge(FLAG_LABEL[f] ?? f, `flag flag-${f}`));
}

export function pointsLine(points) {
  return h('span', { class: 'pts' }, h('b', null, fmtPoints(points)), ' Punkte', h('small', null, ` = ${euro(points)}`));
}

/** Fotoleiste mit signierten URLs, Antippen vergrößert */
export function photoStrip(photos, { onDelete, compareHint = true } = {}) {
  const wrap = h('div', { class: 'photos' });
  const visible = photos.filter((p) => !p.deleted_at);
  if (!visible.length) return wrap;
  signedUrls(visible.map((p) => p.path)).then((urls) => {
    for (const p of visible) {
      const url = urls[p.path];
      const isPdf = p.mime === 'application/pdf';
      const tile = h('div', { class: 'photo' },
        isPdf ? h('a', { class: 'pdf', href: url, target: '_blank', rel: 'noopener' }, 'PDF öffnen')
          : h('img', { src: url, alt: 'Nachweis', loading: 'lazy', onclick: () => lightbox(url) }),
        compareHint && p.duplicate_of && h('span', { class: 'dup', title: 'Diese Datei wurde schon einmal hochgeladen' }, 'Gleiche Datei wie früher – bitte prüfen'),
        onDelete && h('button', { class: 'photo-del', title: 'Foto löschen', onclick: () => onDelete(p) }, '×'));
      wrap.append(tile);
    }
  }).catch(showError);
  return wrap;
}

export function lightbox(url) {
  modal((close) => h('div', { class: 'lightbox', onclick: () => close() }, h('img', { src: url, alt: 'Nachweis groß' })), { wide: true });
}

export function sessionSummary(s) {
  const secs = s.confirmed_seconds ?? s.measured_seconds ?? 0;
  return h('div', { class: 'sum' },
    subjectChip(s.subject_id), ' ', h('b', null, s.goal),
    h('div', { class: 'muted' }, fmtDate(s.learn_date), ' · ', duration(secs),
      s.confirmed_seconds != null && s.measured_seconds != null && s.confirmed_seconds !== s.measured_seconds
        ? ` (gemessen ${duration(s.measured_seconds)})` : ''));
}

export function achievementTitle(a) {
  return `${KIND_LABEL[a.kind]}${a.title && a.title !== KIND_LABEL[a.kind] ? ' – ' + a.title : ''}`;
}

export function ruleExplanation(rule) {
  if (!rule) return null;
  const min = Math.round(rule.time_block_seconds / 60);
  const g = rule.grade_points;
  const row = (k) => h('tr', null, h('td', null, KIND_LABEL[k]), ...[0, 1, 2].map((i) => h('td', null, fmtPoints(g[k][i]))), h('td', null, fmtPoints(g[k][3])));
  return h('div', { class: 'rules' },
    h('p', null, h('b', null, `${rule.time_points_per_block} Punkte je ${min} Minuten`), ' bestätigter Lernzeit. Pausen zählen nicht. ',
      'Kurze Einheiten werden zusammengezählt – keine Minute geht verloren, auch nicht über Nacht oder am Wochenende. ',
      h('b', null, 'Es gibt keine Obergrenze.')),
    h('p', null, '1.000 Punkte = 10 €. Ein Punkt ist ein Cent. Ab 1.000 Punkten kannst du eine Auszahlung anfragen.'),
    h('table', { class: 'tbl' },
      h('thead', null, h('tr', null, h('th', null, 'Note'), h('th', null, '1'), h('th', null, '2'), h('th', null, '3'), h('th', null, '4/5'))),
      h('tbody', null, ['schularbeit', 'test', 'portfolio', 'referat'].map(row))),
    h('p', { class: 'muted' }, 'Für schlechte Noten wird nichts abgezogen. Lernen bleibt belohnt, auch wenn die Note enttäuscht. ',
      'Punkte gibt es erst, wenn ein Elternteil deine Einheit freigegeben hat. Fotos sind Dokumentation – es gibt keine automatische Bewertung.'));
}

// --- Installationshilfe ---------------------------------------------------
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; });

export function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

export function installHelp() {
  if (isStandalone()) return null;
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const box = h('details', { class: 'card install' }, h('summary', null, '📲 App auf dem Homebildschirm installieren'));
  if (ios) {
    box.append(h('ol', null,
      h('li', null, 'Diese Seite in ', h('b', null, 'Safari'), ' öffnen.'),
      h('li', null, 'Auf das Teilen-Symbol tippen (Quadrat mit Pfeil).'),
      h('li', null, h('b', null, '„Zum Home-Bildschirm“'), ' wählen und bestätigen.'),
      h('li', null, 'Lernheld künftig über das neue Symbol starten.')));
  } else {
    box.append(h('ol', null,
      h('li', null, 'In Chrome das Menü ⋮ öffnen.'),
      h('li', null, h('b', null, '„App installieren“'), ' bzw. „Zum Startbildschirm hinzufügen“ wählen.')));
    const btn = h('button', { class: 'btn primary', onclick: async () => {
      if (!deferredPrompt) { toast('Bitte über das Browser-Menü installieren.'); return; }
      deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null;
    } }, 'Jetzt installieren');
    box.append(btn);
  }
  return box;
}

export function downloadCsv(filename, header, data) {
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = '﻿' + [header, ...data].map((r) => r.map(esc).join(';')).join('\r\n');
  const a = h('a', { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })), download: filename });
  document.body.append(a); a.click(); a.remove();
}
