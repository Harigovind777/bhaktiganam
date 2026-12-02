'use strict';

/* Bhaktiganam: god → language → songs, played inside the page with the
   YouTube player. Nothing on the page links out to YouTube, so the app never
   takes over. Hidden songs and the resume point live only on this device. */

const LANGS = {
  ml: { slug: 'malayalam', native: 'മലയാളം', en: 'Malayalam' },
  ta: { slug: 'tamil', native: 'தமிழ்', en: 'Tamil' },
  hi: { slug: 'hindi', native: 'हिन्दी', en: 'Hindi' },
};
const LANG_ORDER = ['ml', 'ta', 'hi'];
const LANG_BY_SLUG = Object.fromEntries(Object.entries(LANGS).map(([code, l]) => [l.slug, code]));

const $ = (sel, root = document) => root.querySelector(sel);
const main = $('#main');

const store = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem('bhakti.' + key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem('bhakti.' + key, JSON.stringify(value)); } catch { /* private mode */ }
  },
};

const hidden = new Set(store.get('hidden', []));
const broken = new Set(store.get('broken', []));
const gods = new Map();
const lists = new Map();
let config = { featured: [], groups: [], gods: [] };
let counts = {};
let covers = {};          // god id → YouTube id of its top song, used when there is no picture
let images = {};          // god id → { src, title, artist, license, license_url, page }
let page = null;          // the song list on screen: { god, lang, songs }
let routeToken = 0;

/* ---------- Helpers ---------- */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Malayalam chillu letters (ൻ ർ ൽ ൾ ൺ ൿ) can be typed two ways; phones differ.
// Fold both ways to the same text so search finds the god either way.
const CHILLU = [['ണ്\u200d', 'ൺ'], ['ന്\u200d', 'ൻ'], ['ര്\u200d', 'ർ'], ['ല്\u200d', 'ൽ'], ['ള്\u200d', 'ൾ'], ['ക്\u200d', 'ൿ']];
function fold(text) {
  let t = String(text ?? '').normalize('NFC');
  for (const [from, to] of CHILLU) t = t.split(from).join(to);
  return t.replace(/[\u200c\u200d]/g, '').toLowerCase();
}

function scriptLang(text) {
  if (/[஀-௿]/.test(text)) return 'ta';
  if (/[ऀ-ॿ]/.test(text)) return 'hi';
  return 'ml';
}

function duration(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

const langsOf = (id) => LANG_ORDER.filter((l) => (counts[id]?.[l] || 0) > 0);
const href = (id, lang) => (lang ? `#/${id}/${LANGS[lang].slug}` : `#/${id}`);

const ICON_BACK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

async function loadList(id, lang) {
  const key = `${id}.${lang}`;
  if (!lists.has(key)) {
    const res = await fetch(`data/songs/${key}.json`, { cache: 'no-cache' });
    if (!res.ok) throw new Error('list missing');
    lists.set(key, (await res.json()).songs || []);
  }
  return lists.get(key).filter((s) => !broken.has(s.id));
}

let toastTimer;
function toast(message, action) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(message)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ''}`;
  if (action) el.querySelector('button').onclick = () => { el.classList.remove('is-shown'); action.run(); };
  el.classList.add('is-shown');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-shown'), action ? 6000 : 3500);
}

/* ---------- Pages ---------- */

function searchText(god, extra = {}) {
  const group = config.groups.find((g) => g.id === god.group);
  return fold([god.id, god.en, god.native, god.sub, extra.label, extra.native, extra.sub, group?.keywords, ...(god.match || [])]
    .filter(Boolean).join(' '));
}

function godPicture(god, cls = 'god-img') {
  const img = images[god.id];
  if (img) return `<img class="${cls}" src="${esc(img.src)}" alt="" loading="lazy" decoding="async" width="400" height="300">`;
  const cover = god.cover || covers[god.id];
  if (cover) return `<img class="${cls} ${cls}--song" src="https://i.ytimg.com/vi/${cover}/mqdefault.jpg" alt="" loading="lazy" decoding="async" width="320" height="180">`;
  return `<span class="${cls} ${cls}--empty"></span>`;
}

function tile(god, extra = {}, featured = false) {
  const native = extra.native || god.native;
  const label = extra.label || god.en;
  const sub = extra.sub || god.sub;
  return `<li><a class="god${featured ? ' god--featured' : ''}" href="${href(god.id)}" data-search="${esc(searchText(god, extra))}">
    ${godPicture(god)}
    <span class="god-text">
      <span class="god-native${[...native].length > 11 ? ' god-native--long' : ''}" lang="${scriptLang(native)}">${esc(native)}</span>
      <span class="god-en" lang="en">${esc(label)}${sub ? `<span class="god-sub">${esc(sub)}</span>` : ''}</span>
    </span>
  </a></li>`;
}

function renderHome() {
  page = null;
  document.title = 'ഭക്തിഗാനം Bhaktiganam';
  const featured = config.featured.map((f) => gods.get(f.id) && tile(gods.get(f.id), f, true)).filter(Boolean).join('');
  const groups = config.groups.map((g) => {
    const members = config.gods.filter((god) => god.group === g.id);
    if (!members.length) return '';
    return `<section class="group" aria-labelledby="g-${g.id}">
      <h2 id="g-${g.id}"><span lang="en">${esc(g.name)}</span><span class="native" lang="${scriptLang(g.native)}">${esc(g.native)}</span></h2>
      <ul class="tiles">${members.map((god) => tile(god)).join('')}</ul>
    </section>`;
  }).join('');

  main.innerHTML = `
    <div class="search">
      <label class="visually-hidden" for="find">Search for a god</label>
      <input id="find" type="search" placeholder="Search a god: Shiva, ശിവൻ" autocomplete="off" enterkeyhint="search">
    </div>
    <p class="noads-link"><a href="#/no-ads">Play without ads using YouTube Premium</a></p>
    <section class="group group--featured" aria-labelledby="g-temple">
      <h2 id="g-temple"><span lang="en">Our temple</span><span class="native">നമ്മുടെ ക്ഷേത്രം</span></h2>
      <ul class="tiles tiles--featured">${featured}</ul>
    </section>
    ${groups}
    <p class="empty-search" hidden>No god found with that name. Try the Malayalam name or a shorter spelling.</p>
    <p class="credits-link"><a href="#/no-ads">Play without ads</a><a href="#/credits">Picture credits</a></p>`;

  $('#find').addEventListener('input', (e) => {
    const q = fold(e.target.value.trim());
    let any = false;
    main.querySelectorAll('.group').forEach((section) => {
      const isFeatured = section.classList.contains('group--featured');
      let shown = 0;
      section.querySelectorAll('.god').forEach((a) => {
        const match = !q || a.dataset.search.includes(q);
        a.parentElement.hidden = !match;
        if (match) shown++;
      });
      section.hidden = (isFeatured && q) || shown === 0;
      if (!section.hidden && shown) any = true;
    });
    $('.empty-search').hidden = any;
  });
}

function renderGod(god) {
  page = null;
  const langs = langsOf(god.id);
  if (langs.length === 1) { location.replace(href(god.id, langs[0])); return; }
  document.title = `${god.native} ${god.en}: Bhaktiganam`;
  main.innerHTML = `
    <a class="back" href="#/">${ICON_BACK}All gods</a>
    <header class="page-head">
      ${godPicture(god, 'head-img')}
      <div>
        <h1 lang="${scriptLang(god.native)}">${esc(god.native)}</h1>
        <p lang="en">${esc(god.en)}${god.sub ? ` (${esc(god.sub)})` : ''}</p>
      </div>
    </header>
    ${langs.length ? `
      <h2 class="ask"><span lang="en">Which language?</span><span class="native">ഏത് ഭാഷയിലെ പാട്ടുകൾ?</span></h2>
      <ul class="langs">${langs.map((l) => `
        <li><a class="lang" href="${href(god.id, l)}">
          <span class="lang-native" lang="${l}">${LANGS[l].native}</span>
          <span class="lang-en" lang="en">${LANGS[l].en}</span>
          <span class="lang-count" lang="en">${counts[god.id][l]} songs</span>
        </a></li>`).join('')}
      </ul>`
    : `<p class="note">Songs for ${esc(god.en)} are not ready yet. The lists update every night, so check again tomorrow.</p>`}`;
}

function songRow(s) {
  const current = player.current();
  const isCurrent = current && current.id === s.id && player.ctx?.god === page?.god.id && player.ctx?.lang === page?.lang;
  return `<li class="song" data-id="${s.id}"${isCurrent ? ' aria-current="true"' : ''}>
    <button class="song-play" type="button" data-act="play" data-id="${s.id}">
      <img src="https://i.ytimg.com/vi/${s.id}/mqdefault.jpg" alt="" loading="lazy" width="104" height="58">
      <span class="song-text">
        <span class="song-title">${esc(s.t)}</span>
        <span class="song-meta"><span class="song-dur">${duration(s.d)}</span>${s.c ? `<span class="song-ch">${esc(s.c)}</span>` : ''}</span>
      </span>
    </button>
    <button class="song-hide" type="button" data-act="hide" data-id="${s.id}" aria-label="Hide this song on this phone: ${esc(s.t)}">Hide</button>
  </li>`;
}

async function renderList(god, lang) {
  const token = routeToken;
  const back = langsOf(god.id).length > 1
    ? `<a class="back" href="${href(god.id)}">${ICON_BACK}${esc(god.en)}: choose language</a>`
    : `<a class="back" href="#/">${ICON_BACK}All gods</a>`;
  document.title = `${god.native} ${LANGS[lang].en} songs: Bhaktiganam`;
  main.innerHTML = `${back}<p class="note">Loading songs…</p>`;

  let all;
  try { all = await loadList(god.id, lang); }
  catch {
    if (token !== routeToken) return;
    main.innerHTML = `${back}<p class="note">This list isn't ready yet. The lists update every night, so check again tomorrow.</p>`;
    return;
  }
  if (token !== routeToken) return;

  const songs = all.filter((s) => !hidden.has(s.id));
  const hiddenHere = all.length - songs.length;
  page = { god, lang, songs };
  main.innerHTML = `
    ${back}
    <header class="page-head">
      ${godPicture(god, 'head-img')}
      <div>
        <h1 lang="${scriptLang(god.native)}">${esc(god.native)}</h1>
        <p lang="en" id="list-count">${songs.length} ${LANGS[lang].en} songs of ${esc(god.en)}</p>
      </div>
    </header>
    <div class="list-actions">
      <button class="btn btn--primary" type="button" data-act="playall">Play all</button>
      <button class="btn" type="button" data-act="shuffle">Shuffle</button>
    </div>
    <ol class="songs">${songs.map(songRow).join('')}</ol>
    ${hiddenHere ? `<button class="btn btn--quiet" type="button" data-act="unhide">Show ${hiddenHere} hidden song${hiddenHere > 1 ? 's' : ''}</button>` : ''}
    <p class="note">New songs are added every night.</p>`;
}

function renderCredits() {
  page = null;
  document.title = 'Picture credits: Bhaktiganam';
  const rows = config.gods.filter((g) => images[g.id]).map((g) => {
    const img = images[g.id];
    const license = img.license_url ? `<a href="${esc(img.license_url)}" rel="noopener">${esc(img.license)}</a>` : esc(img.license);
    return `<li class="credit">
      <img src="${esc(img.src)}" alt="" loading="lazy" width="96" height="72">
      <span><strong>${esc(g.en)}</strong><br>
      <a href="${esc(img.page)}" rel="noopener">${esc(img.title.replace(/^File:/, ''))}</a>${img.artist ? ` by ${esc(img.artist)}` : ''}, ${license}</span>
    </li>`;
  }).join('');
  main.innerHTML = `
    <a class="back" href="#/">${ICON_BACK}All gods</a>
    <header class="page-head"><div><h1 lang="en" class="h1-en">Picture credits</h1></div></header>
    <p class="note">These pictures come from Wikimedia Commons and are free to use under the licences shown.
    Gods not listed here show the cover picture of one of their songs from YouTube.</p>
    <ul class="credits">${rows}</ul>`;
}

function renderNoAds() {
  page = null;
  document.title = 'Play without ads: Bhaktiganam';
  main.innerHTML = `
    <a class="back" href="#/">${ICON_BACK}All gods</a>
    <header class="page-head"><div>
      <h1 lang="en" class="h1-en">Play without ads</h1>
      <p>For a phone signed in to YouTube Premium</p>
    </div></header>
    <p class="note">This website has no sign-in of its own. The songs play through YouTube, and YouTube checks
    who is signed in on this phone's browser. Sign in there once with a YouTube Premium account and the ads stop
    here too. Your password goes only to Google, never to this website.</p>

    <section class="howto" aria-labelledby="h-android">
      <h2 id="h-android">Android phone, in Chrome</h2>
      <ol class="steps">
        <li>Open Chrome, type <strong>youtube.com</strong> in the address bar and press Go.
          Typing it keeps you in Chrome instead of opening the YouTube app.</li>
        <li>Tap <strong>Sign in</strong> at the top right and choose the account that has Premium.
          If your photo is already there, you are signed in.</li>
        <li>Come back to Bhaktiganam in Chrome and play a song.</li>
      </ol>
      <p class="note">If the YouTube app opens anyway: in the phone's Settings, open Apps, then YouTube, then
      Open by default, and turn off <strong>Open supported links</strong>. Then try again.</p>
    </section>

    <section class="howto" aria-labelledby="h-iphone">
      <h2 id="h-iphone">iPhone, in Safari</h2>
      <ol class="steps">
        <li>Open Settings, then Safari, and turn off <strong>Prevent Cross-Site Tracking</strong>.
          On newer iPhones Safari is inside Settings, Apps. Without this, Safari hides the sign-in from the player here.</li>
        <li>In Safari, go to <strong>youtube.com</strong> and sign in with the Premium account.</li>
        <li>Come back to Bhaktiganam in Safari and play a song.</li>
      </ol>
    </section>

    <section class="howto" aria-labelledby="h-know">
      <h2 id="h-know">Good to know</h2>
      <ul class="facts">
        <li>It needs full YouTube Premium. Premium Lite and YouTube Music Premium still show ads before songs.</li>
        <li>Sign in and play songs in the same browser. Being signed in to the YouTube app doesn't count.</li>
        <li>Still seeing ads in Chrome? Open Chrome's Settings, then Site settings, then Third-party cookies,
          and choose <strong>Allow third-party cookies</strong>.</li>
        <li>Sign in only on a phone you own. The same sign-in also opens that account's Gmail and Photos.</li>
      </ul>
    </section>`;
}

function shuffled(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function setListCount() {
  const el = $('#list-count');
  if (el && page) el.textContent = `${page.songs.length} ${LANGS[page.lang].en} songs of ${page.god.en}`;
}

// Takes a song off the list on screen, if that list is showing.
function dropRow(id, god, lang) {
  if (!page || page.god.id !== god || page.lang !== lang) return;
  document.querySelector(`.song[data-id="${id}"]`)?.remove();
  page.songs = page.songs.filter((s) => s.id !== id);
  setListCount();
}

main.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn || !page) return;
  const ctx = { god: page.god.id, lang: page.lang, name: page.god.en };
  const act = btn.dataset.act;

  if (act === 'play') {
    const id = btn.dataset.id;
    // Tapping the song that is already on: carry on from where it is, don't restart it.
    if (player.current()?.id === id && player.ctx?.god === ctx.god && player.ctx?.lang === ctx.lang) {
      if (!player.playing) player.toggle();
      return;
    }
    const i = page.songs.findIndex((s) => s.id === id);
    if (i >= 0) player.start(page.songs, i, ctx);
  } else if (act === 'playall') {
    player.start(page.songs, 0, ctx);
  } else if (act === 'shuffle') {
    player.start(shuffled(page.songs), 0, ctx);
  } else if (act === 'hide') {
    const id = btn.dataset.id;
    const { god, lang } = page;
    hidden.add(id);
    store.set('hidden', [...hidden]);
    dropRow(id, god.id, lang);
    toast('Song hidden on this phone', {
      label: 'Undo',
      run() {
        hidden.delete(id);
        store.set('hidden', [...hidden]);
        // Put it back on screen only if that list is still the one showing.
        if (page && page.god.id === god.id && page.lang === lang) {
          const y = scrollY;
          const token = routeToken;
          renderList(god, lang).then(() => { if (token === routeToken) scrollTo(0, y); });
        }
      },
    });
  } else if (act === 'unhide') {
    (lists.get(`${page.god.id}.${page.lang}`) || []).forEach((s) => hidden.delete(s.id));
    store.set('hidden', [...hidden]);
    renderList(page.god, page.lang);
  }
});

/* ---------- Router ---------- */

// Each page remembers how far down it was scrolled, so Back returns to the
// same spot (for example the god you just opened) instead of the top.
history.scrollRestoration = 'manual';
let scrollSaveTimer;
function saveScroll() {
  clearTimeout(scrollSaveTimer);
  try { history.replaceState({ ...(history.state || {}), y: Math.round(scrollY) }, ''); } catch { /* too many calls */ }
}
addEventListener('scroll', () => { clearTimeout(scrollSaveTimer); scrollSaveTimer = setTimeout(saveScroll, 250); }, { passive: true });
document.addEventListener('click', (e) => { if (e.target.closest('a[href^="#"]')) saveScroll(); }, true);

async function route(first) {
  const token = ++routeToken;
  const y = history.state?.y || 0;
  const [id, slug] = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const god = id && gods.get(id);
  if (id === 'credits') renderCredits();
  else if (id === 'no-ads') renderNoAds();
  else if (!god) renderHome();
  else if (slug && LANG_BY_SLUG[slug]) { scrollTo(0, 0); await renderList(god, LANG_BY_SLUG[slug]); }
  else renderGod(god);
  if (token !== routeToken) return;
  scrollTo(0, y);
  if (first !== true) main.focus({ preventScroll: true });
}

/* ---------- Player ---------- */

const ui = {
  bar: $('#player'),
  title: $('#np-title'),
  sub: $('#np-sub'),
  note: $('#np-note'),
  play: $('#btn-play'),
  prev: $('#btn-prev'),
  next: $('#btn-next'),
  repeat: $('#btn-repeat'),
  shield: $('#shield'),
  poster: $('#poster'),
};
// Off screen until a song is chosen: keep its buttons out of reach of Tab too.
ui.bar.inert = true;

const player = {
  yt: null,
  ready: false,
  pending: null,
  loadedId: null,
  queue: [],
  index: -1,
  ctx: null,
  playing: false,
  userPaused: false,
  interrupted: false,
  resumeAt: 0,
  errors: 0,
  blocked: false,
  repeat: store.get('repeat', 'all'),
  wakeLock: null,

  current() { return this.queue[this.index] || null; },

  start(songs, index, ctx) {
    this.queue = songs.slice();
    this.ctx = ctx;
    this.errors = 0;
    this.playAt(index);
  },

  playAt(index) {
    this.index = index;
    const song = this.current();
    if (!song) return;
    this.userPaused = false;
    this.interrupted = false;
    this.resumeAt = 0;
    this.show(); // bring the player on screen before the video starts loading in it
    this.load(song.id, 0);
    this.save(0);
  },

  load(id, start) {
    if (!this.ready) { this.pending = { id, start }; return; }
    this.loadedId = id;
    this.yt.loadVideoById({ videoId: id, startSeconds: start || 0 });
    this.syncPoster();
    this.checkStarted();
  },

  // Until the song is loaded into the player, show its picture instead of
  // the empty YouTube player.
  syncPoster() {
    const song = this.current();
    ui.poster.hidden = !song || (this.ready && this.loadedId === song.id);
  },

  // iPhones refuse to start sound that wasn't started by a tap, for example
  // when Play was tapped before the player finished loading. First ask for
  // one more tap on Play; if even that is refused, let the person tap the
  // video itself once.
  checkStarted() {
    clearTimeout(this.startTimer);
    this.startTimer = setTimeout(() => {
      if (this.playing || this.userPaused || !this.current()) return;
      const state = this.yt.getPlayerState?.();
      if (state === 3) { this.checkStarted(); return; } // still buffering
      if (!this.blocked) {
        this.blocked = true;
        this.note('Tap play to start the music.');
      } else {
        ui.shield.hidden = true;
        this.note('Tap the picture once to start the music.');
      }
    }, 4000);
  },

  step(dir) {
    const n = this.queue.length;
    for (let k = 1; k <= n; k++) {
      const i = (this.index + dir * k + n * k) % n;
      const s = this.queue[i];
      if (!hidden.has(s.id) && !broken.has(s.id)) return i;
    }
    return -1;
  },

  next() {
    const i = this.step(1);
    if (i >= 0) this.playAt(i);
  },

  prev() {
    if (this.ready && this.playing && this.yt.getCurrentTime() > 5) { this.yt.seekTo(0, true); return; }
    const i = this.step(-1);
    if (i >= 0) this.playAt(i);
  },

  toggle() {
    const song = this.current();
    if (!song) return;
    if (this.playing) {
      this.userPaused = true;
      this.yt.pauseVideo();
      return;
    }
    this.userPaused = false;
    this.interrupted = false;
    if (this.ready && this.loadedId === song.id) { this.yt.playVideo(); this.checkStarted(); }
    else { this.load(song.id, this.resumeAt); this.resumeAt = 0; }
  },

  setRepeat(mode) {
    this.repeat = mode;
    store.set('repeat', mode);
    ui.repeat.dataset.mode = mode;
    ui.repeat.setAttribute('aria-pressed', 'true');
    ui.repeat.setAttribute('aria-label', mode === 'one' ? 'Repeat this song (tap to repeat the whole list)' : 'Repeat the whole list (tap to repeat this song)');
  },

  show() {
    const song = this.current();
    if (!song) return;
    ui.bar.classList.add('is-active');
    ui.bar.inert = false;
    const thumb = `https://i.ytimg.com/vi/${song.id}/mqdefault.jpg`;
    if (ui.poster.getAttribute('src') !== thumb) ui.poster.src = thumb;
    this.syncPoster();
    ui.title.textContent = song.t;
    ui.title.href = href(this.ctx.god, this.ctx.lang);
    ui.sub.textContent = `${this.ctx.name}, ${LANGS[this.ctx.lang].en}`;
    this.note('');
    document.querySelectorAll('.song[aria-current]').forEach((el) => el.removeAttribute('aria-current'));
    if (page && page.god.id === this.ctx.god && page.lang === this.ctx.lang) {
      const row = document.querySelector(`.song[data-id="${song.id}"]`);
      if (row) row.setAttribute('aria-current', 'true');
    }
    if ('mediaSession' in navigator && 'MediaMetadata' in window) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: song.t,
        artist: this.ctx.name,
        album: 'Bhaktiganam',
        artwork: [{ src: `https://i.ytimg.com/vi/${song.id}/mqdefault.jpg`, sizes: '320x180', type: 'image/jpeg' }],
      });
    }
    sizePlayer();
  },

  note(text) { ui.note.textContent = text; sizePlayer(); },

  save(time) {
    const song = this.current();
    if (!song || !this.ctx) return;
    store.set('resume', { ctx: this.ctx, ids: this.queue.map((s) => s.id), id: song.id, t: Math.floor(time || 0) });
  },

  async restore() {
    const saved = store.get('resume', null);
    if (!saved || !saved.ctx) return;
    try {
      const songs = await loadList(saved.ctx.god, saved.ctx.lang);
      const byId = new Map(songs.map((s) => [s.id, s]));
      const queue = (saved.ids || []).map((id) => byId.get(id)).filter(Boolean);
      const index = queue.findIndex((s) => s.id === saved.id);
      if (index < 0 || this.current()) return;
      this.queue = queue;
      this.ctx = saved.ctx;
      this.index = index;
      this.resumeAt = saved.t || 0;
      this.show();
      this.note('Tap play to continue where you stopped.');
    } catch { /* list gone; start fresh */ }
  },

  async keepAwake() {
    if (!('wakeLock' in navigator) || this.wakeLock || document.visibilityState !== 'visible') return;
    try {
      this.wakeLock = await navigator.wakeLock.request('screen');
      this.wakeLock.addEventListener('release', () => { this.wakeLock = null; });
    } catch { /* not allowed right now */ }
  },

  letSleep() {
    if (this.wakeLock) this.wakeLock.release().catch(() => {});
  },

  onState(state) {
    if (typeof state !== 'number') return;
    const S = window.YT.PlayerState;
    if (state === S.PLAYING) {
      this.playing = true;
      this.errors = 0;
      this.interrupted = false;
      this.blocked = false;
      clearTimeout(this.startTimer);
      ui.shield.hidden = false;
      document.body.classList.add('is-playing');
      ui.play.setAttribute('aria-label', 'Pause');
      this.note('');
      this.keepAwake();
    } else if (state === S.PAUSED || state === S.ENDED) {
      this.playing = false;
      document.body.classList.remove('is-playing');
      ui.play.setAttribute('aria-label', 'Play');
      if (state === S.ENDED) {
        if (this.repeat === 'one') { this.yt.seekTo(0, true); this.yt.playVideo(); }
        else this.next();
      } else if (this.userPaused) {
        this.letSleep();
      } else {
        // Paused by something else: a phone call, another app, the screen going off.
        this.interrupted = true;
        this.note('Paused. Tap play to continue.');
      }
    }
  },

  onError(code) {
    const song = this.current();
    if (typeof code !== 'number' || !song) return;
    if ([100, 101, 150].includes(code)) {
      broken.add(song.id);
      store.set('broken', [...broken]);
      dropRow(song.id, this.ctx.god, this.ctx.lang);
    }
    this.errors++;
    if (this.errors >= Math.min(this.queue.length, 6)) {
      this.note("Songs aren't playing. Check the internet connection, then tap play.");
      return;
    }
    toast("Skipped a song that can't play here");
    this.next();
  },
};

function sizePlayer() {
  const h = ui.bar.classList.contains('is-active') ? ui.bar.offsetHeight : 0;
  document.documentElement.style.setProperty('--player-h', `${h}px`);
}

window.onYouTubeIframeAPIReady = () => {
  player.yt = new window.YT.Player('yt', {
    width: '100%',
    height: '100%',
    playerVars: {
      playsinline: 1,
      controls: 0,
      disablekb: 1,
      fs: 0,
      rel: 0,
      iv_load_policy: 3,
      modestbranding: 1,
      origin: location.origin,
    },
    events: {
      onReady() {
        player.ready = true;
        if (player.pending) {
          const { id, start } = player.pending;
          player.pending = null;
          player.load(id, start);
        }
      },
      onStateChange(e) { player.onState(e.data); },
      onError(e) { player.onError(e.data); },
    },
  });
};

ui.play.addEventListener('click', () => player.toggle());
ui.shield.addEventListener('click', () => player.toggle());
ui.next.addEventListener('click', () => player.next());
ui.prev.addEventListener('click', () => player.prev());
ui.repeat.addEventListener('click', () => player.setRepeat(player.repeat === 'all' ? 'one' : 'all'));

if ('mediaSession' in navigator) {
  const on = (action, fn) => { try { navigator.mediaSession.setActionHandler(action, fn); } catch { /* unsupported */ } };
  on('play', () => { if (!player.playing) player.toggle(); });
  on('pause', () => { if (player.playing) player.toggle(); });
  on('nexttrack', () => player.next());
  on('previoustrack', () => player.prev());
}

// Coming back to the page after a call or another app: carry on playing.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (player.playing) player.keepAwake();
  else if (player.interrupted && !player.userPaused && player.ready && player.loadedId) player.yt.playVideo();
});

setInterval(() => {
  if (player.playing && player.ready) player.save(player.yt.getCurrentTime());
}, 5000);

new ResizeObserver(sizePlayer).observe(ui.bar);

/* ---------- Start ---------- */

async function init() {
  player.setRepeat(player.repeat);
  const yt = document.createElement('script');
  yt.src = 'https://www.youtube.com/iframe_api';
  document.head.append(yt);

  let godsData, countsData, imagesData;
  try {
    [godsData, countsData, imagesData] = await Promise.all([
      fetch('data/gods.json', { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }),
      fetch('data/counts.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
      fetch('data/images.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
    ]);
  } catch {
    main.innerHTML = `<p class="note">The list of gods didn't load. Check the internet connection, then try again.</p>
      <button class="btn btn--primary" type="button" onclick="location.reload()">Try again</button>`;
    return;
  }
  config = godsData;
  counts = countsData.counts || {};
  covers = countsData.covers || {};
  images = imagesData || {};
  config.gods.forEach((g) => gods.set(g.id, g));

  window.addEventListener('hashchange', route);
  route(true);
  player.restore();
}

init();
