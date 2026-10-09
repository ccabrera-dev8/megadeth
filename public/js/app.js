'use strict';

/* PWA: registra tu service worker aquí cuando quieras
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js');
}
*/

const SKULL_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" d="M12 2.5c-4.8 0-8.2 3.3-8.2 7.9 0 2.5 1.1 4.6 2.9 5.9v3.4c0 .9.7 1.6 1.6 1.6h.8v-2h1.3v2h2.4v-2h1.3v2h.8c.9 0 1.6-.7 1.6-1.6v-3.4c1.8-1.3 2.9-3.4 2.9-5.9 0-4.6-3.4-7.9-8.2-7.9zM8.9 8.4a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4zm6.2 0a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4zM12 13.4l1.6 2.8h-3.2z"/></svg>';

const state = {
  albums: [],
  songs: new Map(),
  ratings: {},
  setlist: [],
  currentAlbum: null,
};

const $ = (sel) => document.querySelector(sel);

/* ---------- API ---------- */
async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

/* ---------- Helpers ---------- */
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
}

function fmtTime(ms) {
  if (!ms && ms !== 0) return '—';
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? h + ':' : ''}${mm}:${String(s).padStart(2, '0')}`;
}

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

function coverImg(album, cls) {
  if (!album.cover) {
    return `<div class="album-cover-fallback">${esc(album.title.slice(0, 2).toUpperCase())}</div>`;
  }
  return `<img class="${cls || ''}" src="${esc(album.cover)}" alt="Portada de ${esc(album.title)}" loading="lazy"
    onerror="this.outerHTML='<div class=&quot;album-cover-fallback&quot;>${esc(album.title.slice(0, 2).toUpperCase())}</div>'">`;
}

/* ---------- Carga inicial ---------- */
async function loadAll() {
  const [a, r, s] = await Promise.all([
    api('/api/albums'),
    api('/api/ratings'),
    api('/api/setlist'),
  ]);
  state.albums = a.albums;
  state.ratings = r.ratings;
  state.setlist = s.setlist.map((it) => it.songId);
  state.songs.clear();
  for (const album of state.albums) {
    for (const song of album.songs) {
      state.songs.set(song.id, { song, album });
    }
  }
  renderAlbums();
  renderSetlist();
}

/* ---------- Discografía ---------- */
function renderAlbums() {
  const grid = $('#albums-grid');
  grid.innerHTML = state.albums
    .map(
      (album) => `
    <button class="album-card" data-album="${esc(album.id)}">
      ${coverImg(album)}
      <div class="album-title">${esc(album.title)}</div>
      <div class="album-year">${album.year || '—'} · ${album.songs.length} pistas</div>
    </button>`
    )
    .join('');
}

function openAlbum(albumId) {
  const album = state.albums.find((a) => a.id === albumId);
  if (!album) return;
  state.currentAlbum = album;
  $('#modal-title').textContent = album.title;
  $('#modal-meta').textContent = `${album.year || '—'} · ${album.songs.length} pistas · ${fmtTime(album.songs.reduce((n, s) => n + (s.length || 0), 0))}`;
  const cover = $('#modal-cover');
  if (album.cover) {
    cover.src = album.cover;
    cover.alt = `Portada de ${album.title}`;
    cover.hidden = false;
  } else {
    cover.hidden = true;
  }
  renderTracks();
  $('#album-modal').showModal();
}

function renderTracks() {
  const album = state.currentAlbum;
  if (!album) return;
  $('#modal-tracks').innerHTML = album.songs
    .map((song, i) => {
      const score = state.ratings[song.id] || 0;
      const inList = state.setlist.includes(song.id);
      const skulls = [1, 2, 3, 4, 5]
        .map(
          (n) =>
            `<button class="skull ${n <= score ? 'on' : ''}" data-song="${esc(song.id)}" data-score="${n}"
              title="${n} de 5" aria-label="Calificar ${esc(song.title)} con ${n}">${SKULL_SVG}</button>`
        )
        .join('');
      return `
      <li class="track">
        <span class="track-num">${i + 1}</span>
        <span class="track-title">${esc(song.title)}</span>
        <span class="track-dur">${fmtTime(song.length)}</span>
        <span class="rating">${skulls}</span>
        <button class="btn btn-add ${inList ? 'in-list' : ''}" data-add="${esc(song.id)}"
          title="${inList ? 'Quitar del setlist' : 'Agregar al setlist'}">${inList ? '−' : '+'}</button>
      </li>`;
    })
    .join('');
}

/* ---------- Ratings ---------- */
async function rate(songId, score) {
  const current = state.ratings[songId] || 0;
  const value = current === score ? 0 : score;
  try {
    const res = await api(`/api/ratings/${encodeURIComponent(songId)}`, {
      method: 'PUT',
      body: JSON.stringify({ score: value }),
    });
    state.ratings = res.ratings;
    renderTracks();
  } catch (e) {
    toast(e.message);
  }
}

/* ---------- Setlist ---------- */
async function toggleSetlist(songId) {
  try {
    if (state.setlist.includes(songId)) {
      const res = await api(`/api/setlist/${encodeURIComponent(songId)}`, { method: 'DELETE' });
      state.setlist = res.setlist;
      toast('Canción quitada del setlist');
    } else {
      const res = await api('/api/setlist', {
        method: 'POST',
        body: JSON.stringify({ songId }),
      });
      state.setlist = res.setlist;
      toast('Canción agregada al setlist');
    }
    renderTracks();
    renderSetlist();
  } catch (e) {
    toast(e.message);
  }
}

async function moveSetlist(index, delta) {
  const target = index + delta;
  if (target < 0 || target >= state.setlist.length) return;
  const order = [...state.setlist];
  [order[index], order[target]] = [order[target], order[index]];
  try {
    const res = await api('/api/setlist', { method: 'PUT', body: JSON.stringify({ order }) });
    state.setlist = res.setlist;
    renderSetlist();
  } catch (e) {
    toast(e.message);
  }
}

async function removeFromSetlist(songId) {
  try {
    const res = await api(`/api/setlist/${encodeURIComponent(songId)}`, { method: 'DELETE' });
    state.setlist = res.setlist;
    renderSetlist();
    if (state.currentAlbum) renderTracks();
  } catch (e) {
    toast(e.message);
  }
}

async function clearSetlist() {
  try {
    const res = await api('/api/setlist', { method: 'PUT', body: JSON.stringify({ clear: true }) });
    state.setlist = res.setlist;
    renderSetlist();
    if (state.currentAlbum) renderTracks();
    toast('Setlist vaciado');
  } catch (e) {
    toast(e.message);
  }
}

function renderSetlist() {
  const list = $('#setlist-list');
  const empty = $('#setlist-empty');
  const clearBtn = $('#btn-clear');
  const count = state.setlist.length;
  const totalMs = state.setlist.reduce((n, id) => n + (state.songs.get(id)?.song.length || 0), 0);

  $('#setlist-count').textContent = count;
  $('#setlist-total').textContent = count;
  $('#setlist-time').textContent = fmtTime(totalMs);
  clearBtn.hidden = count === 0;
  empty.hidden = count > 0;

  list.innerHTML = state.setlist
    .map((songId, i) => {
      const found = state.songs.get(songId);
      if (!found) return '';
      const { song, album } = found;
      return `
      <li class="setlist-item">
        ${coverImg(album)}
        <div>
          <div class="sl-title">${esc(song.title)}</div>
          <div class="sl-album">${esc(album.title)} (${album.year || '—'})</div>
        </div>
        <span class="sl-dur">${fmtTime(song.length)}</span>
        <span class="sl-actions">
          <button data-move="${i}" data-dir="-1" ${i === 0 ? 'disabled' : ''} title="Subir">▲</button>
          <button data-move="${i}" data-dir="1" ${i === count - 1 ? 'disabled' : ''} title="Bajar">▼</button>
          <button class="sl-remove" data-remove="${esc(songId)}" title="Quitar">✕</button>
        </span>
      </li>`;
    })
    .join('');
}

/* ---------- Tabs ---------- */
function switchTab(name) {
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $('#tab-discografia').hidden = name !== 'discografia';
  $('#tab-setlist').hidden = name !== 'setlist';
}

/* ---------- Eventos ---------- */
document.addEventListener('click', (e) => {
  const tab = e.target.closest('.tab-btn');
  if (tab) return switchTab(tab.dataset.tab);

  const card = e.target.closest('.album-card');
  if (card) return openAlbum(card.dataset.album);

  const skull = e.target.closest('.skull');
  if (skull) return rate(skull.dataset.song, Number(skull.dataset.score));

  const add = e.target.closest('[data-add]');
  if (add) return toggleSetlist(add.dataset.add);

  const move = e.target.closest('[data-move]');
  if (move) return moveSetlist(Number(move.dataset.move), Number(move.dataset.dir));

  const remove = e.target.closest('[data-remove]');
  if (remove) return removeFromSetlist(remove.dataset.remove);
});

$('#modal-close').addEventListener('click', () => $('#album-modal').close());
$('#album-modal').addEventListener('click', (e) => {
  if (e.target.id === 'album-modal') $('#album-modal').close();
});
$('#btn-clear').addEventListener('click', clearSetlist);

/* ---------- Arranque ---------- */
loadAll().catch((e) => {
  $('#albums-grid').innerHTML = `<p class="cargando">No se pudo cargar la discografía: ${esc(e.message)}</p>`;
});
