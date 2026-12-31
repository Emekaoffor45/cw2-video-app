// The whole website: sign in, feed, search, rate, comment and upload.
// It never talks to the database. It asks user-service and video-service, and shows what they answer.
const $ = (selector, root = document) => root.querySelector(selector);
const V = '/api/v1/videos';

// The login pass lives in this tab only and is gone when the tab closes.
let session = JSON.parse(sessionStorage.getItem('session') || 'null');

function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  // As a popover it sits above everything, including an open dialog.
  if (el.matches(':popover-open')) el.hidePopover();
  el.showPopover();
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.hidePopover(), 4000);
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'i');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}
const initial = (name) => (name || '?').trim().charAt(0).toUpperCase();

async function call(service, path, { method = 'GET', body } = {}) {
  // A sleeping service needs some seconds to start, so tell people instead of looking broken.
  const slow = setTimeout(() => toast('Waking the service up. The first visit can take a little while.'), 2500);
  let res;
  try {
    res = await fetch(CONFIG[service] + path, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(session ? { Authorization: 'Bearer ' + session.token } : {}),
      },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error("We can't reach the service. Check your connection and try again.");
  } finally {
    clearTimeout(slow);
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session) {
    signOut();
    throw new Error('Your session has ended. Please log in again.');
  }
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
  return data;
}

// Runs a form's work with its button switched off, and shows any error inside that form.
function onSubmit(form, work, message = $('.message', form)) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('[type=submit]', form);
    button.disabled = true;
    message.textContent = '';
    try { await work(new FormData(form)); } catch (err) { message.textContent = err.message; }
    button.disabled = false;
  });
}

/* ---------- Sign in ---------- */
const signIn = $('#sign-in');
let mode = 'login';

for (const tab of document.querySelectorAll('[data-tab]')) {
  tab.addEventListener('click', () => {
    mode = tab.dataset.tab;
    for (const t of document.querySelectorAll('[data-tab]')) t.setAttribute('aria-pressed', t === tab);
    for (const el of document.querySelectorAll('[data-only=register]')) el.hidden = mode !== 'register';
    signIn.elements.name.required = mode === 'register';
    signIn.elements.password.autocomplete = mode === 'register' ? 'new-password' : 'current-password';
    $('[type=submit]', signIn).textContent = mode === 'register' ? 'Create account' : 'Log in';
    $('.message', signIn).textContent = '';
  });
}

onSubmit(signIn, async (form) => {
  const { name, email, password, role } = Object.fromEntries(form);
  session = await call('users', '/api/v1/users/' + mode, {
    method: 'POST', body: mode === 'register' ? { name, email, password, role } : { email, password },
  });
  sessionStorage.setItem('session', JSON.stringify(session));
  signIn.reset();
  start();
});

function signOut() {
  session = null;
  sessionStorage.removeItem('session');
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
  start();
}
$('#logout').addEventListener('click', signOut);

/* ---------- Feed ---------- */
const feed = $('#feed');
let next = null; // where the next page starts
let search = '';
let loading = false;
let round = 0; // goes up on every new search, so late answers to an old one are ignored
let muted = true;
let speed = 1;

function note(text, buttonText, action) {
  const box = document.createElement('div');
  box.className = 'note';
  const p = document.createElement('p');
  p.textContent = text;
  box.append(p);
  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = buttonText;
    button.addEventListener('click', action);
    box.append(button);
  }
  feed.replaceChildren(box);
}

async function loadFeed() {
  round += 1;
  watcher.disconnect();
  next = null;
  loading = false;
  note('Loading videos…');
  await loadMore(true);
}

async function loadMore(first) {
  if (loading || (!first && !next)) return;
  loading = true;
  const mine = round;
  try {
    const query = new URLSearchParams({ limit: 6 });
    if (search) query.set('search', search);
    if (!first) query.set('cursor', next);
    const { videos, nextCursor } = await call('videos', V + '?' + query);
    if (mine !== round) return;
    if (first) {
      feed.replaceChildren();
      feed.scrollTop = 0;
      if (!videos.length) {
        note(search ? 'No videos match "' + search + '".' : 'No videos yet. Creators can upload the first one.');
      }
    }
    next = nextCursor;
    for (const v of videos) {
      // A new upload can push an old video onto the next page, so skip repeats.
      if (feed.querySelector('[data-id="' + CSS.escape(v.id) + '"]')) continue;
      const card = makeCard(v);
      feed.append(card);
      watcher.observe(card);
    }
  } catch (err) {
    if (mine !== round) return;
    if (first && session) note(err.message, 'Try again', loadFeed);
    else toast(err.message);
  } finally {
    if (mine === round) loading = false;
  }
}

function makeCard(video) {
  const card = $('#video-card').content.firstElementChild.cloneNode(true);
  card.dataset.id = video.id;
  const player = $('video', card);
  for (const b of card.querySelectorAll('.open-comments, .glass')) b.addEventListener('click', () => openComments(video));
  $('.delete', card).addEventListener('click', () => askDelete(video));
  player.addEventListener('click', () => {
    if (player.paused) return player.play().catch(() => {});
    player.pause();
    card.classList.add('stopped');
  });
  // Links run out after an hour. If one fails, ask for a fresh one the next time it's on screen.
  player.addEventListener('error', () => { if (player.src) card.dataset.stale = '1'; });
  player.addEventListener('playing', () => card.classList.remove('stopped'));
  for (const b of card.querySelectorAll('[data-move]')) b.addEventListener('click', () => move(Number(b.dataset.move)));
  $('.sound', card).addEventListener('click', () => {
    muted = !muted;
    for (const c of feed.children) showSound(c);
  });

  // Fast-forward: drag the bar, press the left or right arrow key, or change the speed.
  const seek = $('.seek', card);
  const position = $('input', seek);
  const showTime = () => {
    seek.hidden = !Number.isFinite(player.duration);
    if (seek.hidden) return;
    position.max = player.duration;
    position.value = player.currentTime;
    position.setAttribute('aria-valuetext', clock(player.currentTime) + ' of ' + clock(player.duration));
    $('.time', seek).textContent = clock(player.currentTime) + ' / ' + clock(player.duration);
  };
  for (const name of ['loadedmetadata', 'timeupdate', 'seeked']) player.addEventListener(name, showTime);
  player.addEventListener('loadedmetadata', () => { player.playbackRate = speed; });
  position.addEventListener('input', () => { player.currentTime = Number(position.value); });
  $('.speed', card).addEventListener('click', () => {
    speed = { 1: 1.5, 1.5: 2, 2: 1 }[speed];
    for (const c of feed.children) showSpeed(c);
  });

  const stars = $('.stars', card);
  for (let n = 1; n <= 5; n += 1) {
    const star = document.createElement('button');
    star.type = 'button';
    star.append(icon('star'));
    star.setAttribute('aria-label', n + (n === 1 ? ' star' : ' stars'));
    star.addEventListener('click', async () => {
      try {
        const { rating } = await call('videos', V + '/' + video.id + '/rating', { method: 'PUT', body: { stars: n } });
        video.rating = rating;
        showRating(card, rating);
        toast('You gave this ' + n + (n === 1 ? ' star.' : ' stars.'));
      } catch (err) { toast(err.message); }
    });
    stars.append(star);
  }
  fillCard(card, video);
  showSound(card);
  showSpeed(card);
  return card;
}

// textContent (never innerHTML) means a title or comment can't run code on someone's page.
function fillCard(card, video) {
  $('h2', card).textContent = video.title;
  $('.by', card).textContent = video.creatorName;
  $('.about', card).textContent = video.description;
  const aiText = video.aiDescription || {
    waiting: 'in progress…', working: 'in progress…', done: 'nothing recognised in this video', failed: 'not available',
  }[video.aiStatus];
  $('.ai', card).textContent = 'AI description: ' + aiText;
  $('.ai', card).hidden = !aiText || video.status !== 'ready';
  $('.delete', card).hidden = !video.mine;
  const state = $('.state', card);
  state.textContent = video.status === 'failed' ? "This video couldn't be processed" : 'Processing…';
  state.hidden = video.status === 'ready';
  if (video.thumbnailUrl) $('video', card).poster = video.thumbnailUrl;
  showRating(card, video.rating);
}

function showRating(card, { average, count }) {
  [...$('.stars', card).children].forEach((s, i) => s.classList.toggle('on', i < Math.round(average)));
  $('.average', card).textContent = count ? average + ' (' + count + ')' : 'No ratings yet';
}

function showSound(card) {
  const player = $('video', card);
  if (!player) return;
  player.muted = muted;
  $('.sound use', card).setAttribute('href', muted ? '#i-mute' : '#i-sound');
  $('.sound .word', card).textContent = muted ? 'Sound off' : 'Sound on';
  $('.sound', card).setAttribute('aria-label', muted ? 'Turn sound on' : 'Turn sound off');
}

// One video up or down, with the arrow buttons or the arrow keys.
function move(step) {
  feed.scrollBy({ top: step * feed.clientHeight });
}
document.addEventListener('keydown', (event) => {
  if (!session || $('dialog[open]') || event.target.matches('input, textarea')) return;
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  const jump = { ArrowRight: 5, ArrowLeft: -5 }[event.key]; // seconds
  const player = $('[data-visible="1"] video', feed);
  if (step) move(step);
  else if (jump && player && Number.isFinite(player.duration)) {
    player.currentTime = Math.min(Math.max(player.currentTime + jump, 0), player.duration);
  } else return;
  event.preventDefault();
});

function showSpeed(card) {
  const player = $('video', card);
  if (!player) return;
  player.playbackRate = speed;
  $('.speed .disc', card).textContent = speed + 'x';
  $('.speed', card).setAttribute('aria-label', 'Playback speed, now ' + speed + 'x');
}

const clock = (seconds) => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');

// Plays only the video on screen, and asks for its link only when it's needed.
const watcher = new IntersectionObserver((entries) => {
  for (const { target: card, isIntersecting } of entries) {
    card.dataset.visible = isIntersecting ? '1' : '';
    if (isIntersecting) {
      play(card);
      loadTop(card).catch(() => {}); // an extra, so the video carries on without it
      const cards = [...feed.children];
      if (cards.indexOf(card) >= cards.length - 2) loadMore(false);
    } else {
      $('video', card).pause();
    }
  }
}, { root: feed, threshold: 0.6 });

async function play(card) {
  const player = $('video', card);
  try {
    if (!player.src || card.dataset.stale) {
      const { video, playUrl } = await call('videos', V + '/' + card.dataset.id);
      delete card.dataset.stale;
      fillCard(card, video);
      player.src = playUrl;
      if (isBusy(video)) setTimeout(() => checkAgain(card, video.status), 5000);
    }
    if (card.dataset.visible) await player.play();
  } catch (err) {
    // The browser may refuse to autoplay, or the person scrolled on. Both are fine.
    if (!['NotAllowedError', 'AbortError', 'NotSupportedError'].includes(err.name)) toast(err.message);
  }
}

// While a video is being converted or described, look again until both are done.
const isBusy = (video) => video.status === 'processing' || ['waiting', 'working'].includes(video.aiStatus);

async function checkAgain(card, before, tries = 0) {
  if (!card.isConnected || !session || tries > 90) return;
  try {
    const { video } = await call('videos', V + '/' + card.dataset.id);
    fillCard(card, video);
    if (before === 'processing' && video.status !== 'processing') { // switch to the converted copy, which also keeps checking
      card.dataset.stale = '1';
      if (card.dataset.visible) return play(card);
    }
    if (!isBusy(video)) return;
    before = video.status;
  } catch { /* try again below */ }
  setTimeout(() => checkAgain(card, before, tries + 1), 10000);
}

$('#search').addEventListener('submit', (event) => {
  event.preventDefault();
  search = event.target.elements.q.value.trim();
  loadFeed();
});
$('#search input').addEventListener('search', (event) => { // the small x in the search box
  if (!event.target.value && search) { search = ''; loadFeed(); }
});
$('#home').addEventListener('click', () => {
  if (!session) return;
  search = '';
  $('#search').reset();
  loadFeed();
});

/* ---------- Comments ---------- */
// The three newest comments sit on the video itself. Pressing them opens the full list.
function showTop(card, comments) {
  const lines = comments.slice(0, 3).map(({ authorName, text }) => {
    const line = document.createElement('span');
    const name = document.createElement('b');
    name.textContent = authorName;
    line.append(name, ' ' + text);
    return line;
  });
  $('.glass', card).replaceChildren(...(lines.length ? lines : ['Be the first to comment']));
  $('.glass', card).hidden = false;
}

async function loadTop(card) {
  const { comments } = await call('videos', V + '/' + card.dataset.id + '/comments?limit=3');
  showTop(card, comments);
}

const commentsBox = $('#comments');
let commentsFor = null;

function commentLine({ authorName, text, createdAt }) {
  const li = document.createElement('li');
  const face = document.createElement('span');
  face.className = 'face';
  face.textContent = initial(authorName);
  const words = document.createElement('div');
  const name = document.createElement('b');
  name.textContent = authorName;
  const when = document.createElement('small');
  when.textContent = new Date(createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const body = document.createElement('p');
  body.textContent = text;
  words.append(name, when, body);
  li.append(face, words);
  return li;
}

async function openComments(video) {
  commentsFor = video.id;
  const list = $('#comment-list');
  list.replaceChildren('Loading…');
  $('.message', commentsBox).textContent = '';
  $('#comment-form').reset();
  commentsBox.showModal();
  try {
    const { comments } = await call('videos', V + '/' + video.id + '/comments');
    if (commentsFor !== video.id) return;
    list.replaceChildren(...comments.map(commentLine));
    if (!comments.length) list.replaceChildren('No comments yet. Say something first.');
  } catch (err) {
    list.replaceChildren();
    $('.message', commentsBox).textContent = err.message;
  }
}

onSubmit($('#comment-form'), async (form) => {
  await call('videos', V + '/' + commentsFor + '/comments', { method: 'POST', body: { text: form.get('text') } });
  const card = feed.querySelector('[data-id="' + CSS.escape(commentsFor) + '"]');
  if (card) loadTop(card).catch(() => {});
  commentsBox.close();
  toast('Comment posted.');
}, $('.message', commentsBox));

/* ---------- Delete ---------- */
const confirmBox = $('#confirm');
let deleting = null;

function askDelete(video) {
  deleting = video.id;
  $('#confirm-name').textContent = video.title;
  $('.message', confirmBox).textContent = '';
  confirmBox.showModal();
}

onSubmit($('#confirm-form'), async () => { // video-service checks that it's really your video
  await call('videos', V + '/' + deleting, { method: 'DELETE' });
  confirmBox.close();
  toast('Video deleted.');
  loadFeed();
});

/* ---------- Upload ---------- */
const uploadBox = $('#upload');
const uploadForm = $('#upload-form');
const bar = $('progress', uploadBox);
let sending = null;

$('#open-upload').addEventListener('click', () => uploadBox.showModal());
for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());
// A click outside the comments closes them. The upload box stays, so a slip can't cancel an upload.
commentsBox.addEventListener('click', (event) => { if (event.target === commentsBox) commentsBox.close(); });
uploadBox.addEventListener('close', () => { if (sending) sending.abort(); });

// Sends the file straight to Blob Storage. XMLHttpRequest is used because it reports progress.
function sendFile(url, file, type) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    sending = xhr;
    xhr.open('PUT', url);
    xhr.setRequestHeader('x-ms-blob-type', 'BlockBlob');
    xhr.setRequestHeader('Content-Type', type);
    xhr.upload.onprogress = (e) => { 
      if (!e.lengthComputable) return;
      bar.value = (e.loaded / e.total) * 100;
      $('[type=submit]', uploadForm).textContent = 'Uploading ' + Math.round(bar.value) + '%';
    };
    xhr.onload = () => (xhr.status === 201 ? resolve() : reject(new Error('The upload was refused. Please try again.')));
    xhr.onerror = () => reject(new Error('The upload stopped. Check your connection and try again.'));
    xhr.onabort = () => reject(new Error('Upload cancelled.'));
    xhr.onloadend = () => { sending = null; };
    xhr.send(file);
  });
}

function showFile() {
  const file = uploadForm.elements.file.files[0];
  $('#file-name').textContent = file ? file.name : 'Choose a video, or drop it here';
  $('#file-info').textContent = file ? (file.size / 1024 / 1024).toFixed(1) + ' MB' : 'MP4, WebM or MOV, up to 200 MB';
  $('.drop', uploadForm).classList.toggle('full', !!file);
}
uploadForm.elements.file.addEventListener('change', showFile);

const TYPES = { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' };

onSubmit(uploadForm, async (form) => {
  const file = form.get('file');
  const type = TYPES[file.name.split('.').pop().toLowerCase()];
  if (!type) throw new Error('Choose an MP4, WebM or MOV video.');
  if (file.size > 200 * 1024 * 1024) throw new Error('This video is over 200 MB. Choose a smaller one.');
  bar.value = 0;
  bar.hidden = false;
  try {
    const { video, uploadUrl } = await call('videos', V, {
      method: 'POST', body: { title: form.get('title'), description: form.get('description'), contentType: type },
    });
    await sendFile(uploadUrl, file, type);
    await call('videos', V + '/' + video.id + '/complete', { method: 'POST' });
  } finally {
    bar.hidden = true;
    $('[type=submit]', uploadForm).textContent = 'Upload';
  }
  uploadForm.reset();
  showFile();
  uploadBox.close();
  toast('Uploaded. We are preparing your video now.');
  search = '';
  $('#search').reset();
  loadFeed();
});

/* ---------- Start ---------- */
function start() {
  $('#welcome').hidden = !!session;
  for (const part of ['#feed', 'header']) $(part).hidden = !session;
  if (!session) { round += 1; watcher.disconnect(); feed.replaceChildren(); return; }
  $('#who').textContent = session.user.name;
  $('#my-face').textContent = initial(session.user.name);
  $('#role').textContent = session.user.role === 'creator' ? 'Creator' : 'Viewer';
  $('#open-upload').hidden = session.user.role !== 'creator'; // video-service checks the role again
  loadFeed();
}
start();
