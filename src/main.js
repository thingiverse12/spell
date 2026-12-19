// NäraTV — UI wiring. Everything the visitor can press lives here.

import { Signaling } from './signaling.js';
import { Media, inFrame } from './media.js';
import { Session } from './session.js';
import { COUNTRIES, GENDERS, WANTS, findCountry, findGender } from './countries.js';
import { loadPrefs, savePrefs, clearPrefs } from './store.js';
import { scanText, categoryLabel } from './moderation.js';
import { VisualGuard, createSampler, analyseFrame } from './visual-guard.js';
import {
  $, el, formatCount, toast, openSheet, closeSheet, bindSheetDismiss,
} from './ui.js';

const dom = {
  stage: $('#stage'),
  waiting: $('#waiting'),
  waitTitle: $('#waitTitle'),
  waitSub: $('#waitSub'),
  cancelSearch: $('#cancelSearch'),
  copyLink: $('#copyLink'),
  actions: $('#stageActions'),
  peerChip: $('#peerChip'),
  peerFlag: $('#peerFlag'),
  peerName: $('#peerName'),
  callTimer: $('#callTimer'),
  remoteVideo: $('#remoteVideo'),
  selfVideo: $('#selfVideo'),
  pip: $('#pip'),
  pipVideo: $('#pipVideo'),
  pipOff: $('#pipOff'),
  pipSwap: $('#pipSwap'),
  preview: $('#preview'),
  previewEmpty: $('#previewEmpty'),
  enableCam: $('#enableCam'),
  onlineCount: $('#onlineCount'),
  genderEmoji: $('#genderEmoji'),
  countryFlag: $('#countryFlag'),
  pickGender: $('#pickGender'),
  pickCountry: $('#pickCountry'),
  tabStart: $('#tabStart'),
  startCta: $('#startCta'),
  chatPanel: $('#chatPanel'),
  chatLog: $('#chatLog'),
  chatForm: $('#chatForm'),
  chatInput: $('#chatInput'),
  chatBadge: $('#chatBadge'),
  tabChatBadge: $('#tabChatBadge'),
  btnMute: $('#btnMute'),
  btnCam: $('#btnCam'),
  btnChat: $('#btnChat'),
  btnReport: $('#btnReport'),
  stageCover: $('#stageCover'),
  coverNext: $('#coverNext'),
  coverReport: $('#coverReport'),
  coverShow: $('#coverShow'),
  chatWarn: $('#chatWarn'),
  btnSkip: $('#btnSkip'),
  btnHangup: $('#btnHangup'),
  closeChat: $('#closeChat'),
};

const prefs = loadPrefs();
const media = new Media();
const signal = new Signaling();
const session = new Session({ signal, media, getPrefs: () => prefs });

let localStream = null;
let remoteStream = null;
let swapped = false;
let callStarted = 0;
let callTicker = 0;
let searchTimer = 0;
let unread = 0;
let starting = false;

/* safety */
let guard = new VisualGuard();
let sampler = null;
let scanTimer = 0;
let scanTicks = 0;
let guardSuspended = false;
let selfNudged = false;
let warnTimer = 0;

/* ── rendering the small stuff ─────────────────────────── */

function renderPrefs() {
  const country = findCountry(prefs.country);
  dom.countryFlag.textContent = country.flag;
  dom.genderEmoji.textContent = findGender(prefs.gender).emoji;
}

function updateOnline(count) {
  dom.onlineCount.textContent = formatCount(count);
}

function renderVideos() {
  const searching = !remoteStream;
  const bigIsSelf = searching || swapped;

  dom.remoteVideo.srcObject = bigIsSelf ? localStream : remoteStream;
  dom.remoteVideo.classList.toggle('is-self', bigIsSelf);
  dom.remoteVideo.muted = bigIsSelf;

  dom.pipVideo.srcObject = swapped ? remoteStream : localStream;
  dom.pipVideo.muted = !swapped;
  dom.pip.hidden = searching;
  dom.pipSwap.hidden = searching || !localStream;

  dom.preview.classList.toggle('live', Boolean(localStream));
  dom.selfVideo.srcObject = localStream;
  dom.pipOff.hidden = !media.cameraOff;

  for (const video of [dom.remoteVideo, dom.selfVideo, dom.pipVideo]) {
    const playing = video.play?.();
    if (playing?.catch) playing.catch(() => {});
  }
}

function setWaiting(title, sub, { spinner = true } = {}) {
  dom.waitTitle.textContent = title;
  dom.waitSub.textContent = sub;
  dom.waiting.querySelector('.pulse').style.display = spinner ? '' : 'none';
  dom.waiting.hidden = false;
}

function showStage() {
  if (!dom.stage.hidden) return;
  dom.stage.hidden = false;
  dom.chatPanel.hidden = true;
  resetTimer();
}

function hideStage() {
  dom.stage.hidden = true;
  dom.chatPanel.hidden = true;
  dom.actions.hidden = true;
  dom.peerChip.hidden = true;
  dom.callTimer.hidden = true;
  dom.waiting.hidden = false;
  clearInterval(callTicker);
  clearTimeout(searchTimer);
  dom.tabStart.classList.remove('is-busy');
  dom.tabStart.setAttribute('aria-label', 'Starta videochatt');
  stopScan();
  uncoverStage({ resume: false });
  remoteStream = null;
  swapped = false;
  renderVideos();
  setUnread(0);
}

function startTimer() {
  callStarted = Date.now();
  dom.callTimer.hidden = false;
  const paint = () => {
    const seconds = Math.floor((Date.now() - callStarted) / 1000);
    const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
    const ss = String(seconds % 60).padStart(2, '0');
    dom.callTimer.textContent = `${mm}:${ss}`;
  };
  paint();
  clearInterval(callTicker);
  callTicker = setInterval(paint, 1000);
}

function resetTimer() {
  clearInterval(callTicker);
  dom.callTimer.hidden = true;
  dom.callTimer.textContent = '00:00';
}

function setUnread(count) {
  unread = count;
  for (const badge of [dom.chatBadge, dom.tabChatBadge]) {
    badge.hidden = count <= 0;
    badge.textContent = count > 9 ? '9+' : String(count);
  }
}

/* ── stage states ──────────────────────────────────────── */

session.on('local', (stream) => {
  localStream = stream;
  if (stream) {
    media.setMuted(prefs.muted);
    media.setCameraOff(prefs.cameraOff);
  }
  renderVideos();
});

session.on('remote', (stream) => {
  remoteStream = stream;
  if (!stream) swapped = false;
  renderVideos();
  if (stream) {
    dom.waiting.hidden = true;
    dom.actions.hidden = false;
    dom.peerChip.hidden = false;
    dom.waiting.hidden = true;
  }
});

session.on('peer', (peer) => {
  if (!peer) {
    dom.peerChip.hidden = true;
    return;
  }
  const country = findCountry(peer.country);
  dom.peerFlag.textContent = country.flag;
  const gender = GENDERS.find((g) => g.id === peer.gender);
  dom.peerName.textContent = gender ? `Främling ${gender.emoji}` : 'Främling';
  dom.peerChip.hidden = false;
});

session.on('state', ({ state }) => {
  switch (state) {
    case 'requesting':
      showStage();
      setWaiting('Slår på kameran…', 'Tillåt kamera och mikrofon om webbläsaren frågar.');
      dom.actions.hidden = true;
      dom.tabStart.classList.add('is-busy');
      break;

    case 'searching':
      showStage();
      dom.actions.hidden = true;
      dom.peerChip.hidden = true;
      dom.callTimer.hidden = true;
      clearInterval(callTicker);
      setWaiting('Söker efter någon att prata med…', 'Du matchas med en slumpmässig främling.');
      dom.tabStart.classList.add('is-busy');
      dom.tabStart.setAttribute('aria-label', 'Avsluta sökningen');
      clearTimeout(searchTimer);
      dom.copyLink.hidden = true;
      searchTimer = setTimeout(() => {
        if (session.state !== 'searching') return;
        setWaiting(
          'Ingen annan är online just nu',
          'Öppna sidan i en andra flik eller skicka länken till en vän – då matchas ni direkt.',
        );
        dom.copyLink.hidden = false;
      }, 12_000);
      break;

    case 'connecting':
      showStage();
      dom.tabStart.classList.add('is-busy');
      if (!remoteStream) setWaiting('Ansluter…', 'Hittade någon. Ett ögonblick.');
      break;

    case 'connected':
      showStage();
      dom.waiting.hidden = true;
      dom.actions.hidden = false;
      dom.peerChip.hidden = false;
      dom.tabStart.classList.remove('is-busy');
      dom.tabStart.setAttribute('aria-label', 'Avsluta samtalet');
      clearTimeout(searchTimer);
      startTimer();
      break;

    case 'idle':
      hideStage();
      break;

    default:
      break;
  }
});

session.on('error', (err) => showMediaError(err));

session.on('notice', (text) => toast(text, 3200));

session.on('status', (status) => {
  if (status.state === 'offline') toast('Tappade kontakten med servern.', 4000);
});

session.on('chat', ({ text, mine }) => {
  addBubble(text, mine);
  if (!mine && dom.chatPanel.hidden) setUnread(unread + 1);
});

/* ── media errors ──────────────────────────────────────── */

function retryStart() {
  showStage();
  session.start();
}

function showMediaError(err) {
  const friendly = {
    title: err?.title || 'Kameran kunde inte startas',
    message: err?.message || 'Försök igen.',
    canTest: err?.canTest !== false,
  };
  openSheet(friendly.title, (body, close) => {
    body.append(el('p', { text: friendly.message }));
    if (friendly.canTest) {
      body.append(el('p', {
        class: 'note',
        text: 'Du kan prova hela videochatten i testläge – då används en animerad bild i stället för kameran.',
      }));
    }
    body.append(el('button', {
      class: 'btn green block',
      type: 'button',
      text: 'Försök igen',
      onclick: () => {
        close();
        retryStart();
      },
    }));
    if (friendly.canTest) {
      body.append(el('button', {
        class: 'btn block',
        style: 'margin-top:8px',
        type: 'button',
        text: 'Fortsätt i testläge',
        onclick: () => {
          close();
          media.synthetic();
          retryStart();
        },
      }));
    }
    if (inFrame()) {
      body.append(el('button', {
        class: 'btn block',
        style: 'margin-top:8px',
        type: 'button',
        text: 'Öppna i en egen flik',
        onclick: () => window.open(location.href, '_blank', 'noopener'),
      }));
    }
  });
}

/* ── starting and stopping ─────────────────────────────── */

function startCall() {
  if (starting) return;
  if (session.state !== 'idle') return;
  if (!prefs.acceptedRules) {
    openRules({ startAfter: true });
    return;
  }
  starting = true;
  showStage();
  session.start().finally(() => {
    starting = false;
  });
}

function stopEverything() {
  session.hangup();
  hideStage();
}

function toggleCall() {
  if (session.state === 'idle') startCall();
  else stopEverything();
}

dom.tabStart.addEventListener('click', toggleCall);
dom.startCta?.addEventListener('click', toggleCall);

dom.cancelSearch.addEventListener('click', () => stopEverything());
dom.btnHangup.addEventListener('click', () => {
  session.hangup();
  hideStage();
  toast('Samtalet avslutades');
});

dom.btnSkip.addEventListener('click', () => {
  if (session.state !== 'connected') return;
  session.next();
  toast('Söker nästa person…', 1600);
});

dom.copyLink.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    toast('Länken är kopierad');
  } catch {
    toast(location.href, 6000);
  }
});

dom.pipSwap.addEventListener('click', () => {
  if (!remoteStream) return;
  swapped = !swapped;
  renderVideos();
});

/* ── microphone and camera ─────────────────────────────── */

function paintToggles() {
  dom.btnMute.setAttribute('aria-pressed', String(media.muted));
  dom.btnCam.setAttribute('aria-pressed', String(media.cameraOff));
  dom.pipOff.hidden = !media.cameraOff;
}

dom.btnMute.addEventListener('click', () => {
  prefs.muted = media.setMuted(!media.muted);
  savePrefs(prefs);
  paintToggles();
  toast(prefs.muted ? 'Mikrofonen är av' : 'Mikrofonen är på', 1400);
});

dom.btnCam.addEventListener('click', () => {
  prefs.cameraOff = media.setCameraOff(!media.cameraOff);
  savePrefs(prefs);
  paintToggles();
  toast(prefs.cameraOff ? 'Kameran är av' : 'Kameran är på', 1400);
});

dom.enableCam.addEventListener('click', async () => {
  try {
    const stream = await media.open({
      videoDeviceId: prefs.cameraId,
      audioDeviceId: prefs.micId,
    });
    session.emit('local', stream);
  } catch (err) {
    showMediaError(err);
  }
});

/* ── safety: what is on screen ─────────────────────────── */

function startScan() {
  stopScan();
  if (!sampler) {
    try {
      sampler = createSampler();
    } catch {
      sampler = null;
    }
  }
  // No 2D canvas (test mode / very old browser): nothing to scan, and the
  // call must still work. The report button is still there.
  if (!sampler) return;
  scanTicks = 0;
  scanTimer = setInterval(scanFrame, 700);
}

function stopScan() {
  clearInterval(scanTimer);
  scanTimer = 0;
}

function scanFrame() {
  if (dom.stage.hidden || guardSuspended || !sampler) return;

  const theirs = swapped ? dom.pipVideo : dom.remoteVideo;
  const image = sampler(theirs);
  if (image) {
    guard.push(analyseFrame(image.data, image.width, image.height));
    if (guard.alerted) {
      coverStage();
      return;
    }
  }

  // A gentle nudge about your own camera, never a block.
  scanTicks += 1;
  if (scanTicks % 3 === 0 && !selfNudged && localStream && !media.cameraOff) {
    const own = sampler(swapped ? dom.remoteVideo : dom.pipVideo);
    if (own && analyseFrame(own.data, own.width, own.height).verdict === 'explicit') {
      selfNudged = true;
      toast('Kameran visar mycket hud. Nakenhet är inte tillåtet här.', 5200);
    }
  }
}

function coverStage() {
  stopScan();
  dom.stage.classList.add('is-covered');
  dom.stageCover.hidden = false;
}

function uncoverStage({ resume = true } = {}) {
  dom.stage.classList.remove('is-covered');
  dom.stageCover.hidden = true;
  if (resume && !dom.stage.hidden) startScan();
}

function resetGuard() {
  stopScan();
  guard = new VisualGuard();
  guardSuspended = false;
  selfNudged = false;
  uncoverStage({ resume: false });
}

session.on('remote', (stream) => {
  resetGuard();
  if (stream) startScan();
});

dom.coverNext.addEventListener('click', () => {
  resetGuard();
  session.next();
});

dom.coverReport.addEventListener('click', openReport);

dom.coverShow.addEventListener('click', () => {
  guardSuspended = true;
  guard.reset();
  uncoverStage({ resume: false });
  toast('Bilden visas igen. Rapportera om personen bryter mot reglerna.', 4000);
});

/* ── safety: what is written ───────────────────────────── */

const capitalise = (word) => word.charAt(0).toUpperCase() + word.slice(1);

function showChatWarning(text) {
  dom.chatWarn.textContent = text;
  dom.chatWarn.hidden = false;
  dom.chatInput.focus();
  clearTimeout(warnTimer);
  warnTimer = setTimeout(() => {
    dom.chatWarn.hidden = true;
  }, 7000);
}

function addSystemBubble(text) {
  const empty = dom.chatLog.querySelector('.empty');
  if (empty) empty.remove();
  dom.chatLog.append(el('div', { class: 'bubble guard', text }));
  dom.chatLog.scrollTop = dom.chatLog.scrollHeight;
}

// The other person wrote something the filter stopped.
session.on('chat-blocked', () => {
  addSystemBubble('Ett meddelande blockerades av säkerhetsfiltret.');
  if (dom.chatPanel.hidden) setUnread(unread + 1);
});

// The server stopped one of our own messages.
session.on('moderated', (msg) => {
  if (msg?.action === 'cooldown') {
    openSheet('Du är pausad', (body, close) => {
      body.append(el('p', {
        text: 'Du har brutit mot reglerna flera gånger och är pausad i en minut. Sexuellt språk, hat och hot leder till avstängning.',
      }));
      body.append(el('button', {
        class: 'btn green block',
        type: 'button',
        text: 'Jag förstår',
        onclick: close,
      }));
    });
    return;
  }
  showChatWarning('Meddelandet skickades inte. Servern stoppade det eftersom det bröt mot reglerna.');
  toast('Meddelandet blockerades – tänk på reglerna.', 3600);
});

// The server refuses to match us because of an earlier strike.
session.on('cooldown', (msg) => {
  const seconds = Math.max(1, Number(msg?.seconds) || 60);
  session.hangup();
  openSheet('Vänta lite', (body, close) => {
    body.append(el('p', {
      text: `Du är pausad i ${seconds} sekunder eftersom du brutit mot reglerna.`,
    }));
    body.append(el('p', {
      class: 'note',
      text: 'Nakenhet, sexuellt språk, hat och hot är inte tillåtet på NäraTV.',
    }));
    body.append(el('button', {
      class: 'btn green block',
      type: 'button',
      text: 'Okej',
      onclick: close,
    }));
  });
});

/* ── chat ──────────────────────────────────────────────── */

function addBubble(text, mine) {
  const empty = dom.chatLog.querySelector('.empty');
  if (empty) empty.remove();
  dom.chatLog.append(el('div', { class: `bubble ${mine ? 'me' : 'them'}`, text }));
  dom.chatLog.scrollTop = dom.chatLog.scrollHeight;
}

function openChat() {
  if (session.state !== 'connected') {
    openSheet('Chatt', (body) => {
      body.append(el('p', { text: 'Chatten öppnas när du pratar med någon.' }));
      body.append(el('p', {
        class: 'note',
        text: 'Du kan skriva till personen du matchas med, till exempel om ljudet inte fungerar.',
      }));
    });
    return;
  }
  dom.chatPanel.hidden = false;
  setUnread(0);
  if (!dom.chatLog.children.length) {
    dom.chatLog.append(el('div', {
      class: 'empty',
      text: 'Säg hej! Meddelanden syns bara för dig och personen du pratar med.',
    }));
  }
  dom.chatInput.focus();
}

dom.btnChat.addEventListener('click', openChat);
dom.closeChat.addEventListener('click', () => {
  dom.chatPanel.hidden = true;
});

dom.chatForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = dom.chatInput.value;
  if (!text.trim()) return;

  // Instant local check; the server checks again before anything is relayed.
  const verdict = scanText(text);
  if (verdict.flagged) {
    showChatWarning(
      `Meddelandet skickades inte. ${capitalise(categoryLabel(verdict.categories))} är inte tillåtet här.`,
    );
    return;
  }

  if (session.sendChat(text)) dom.chatInput.value = '';
  dom.chatInput.focus();
});

function openReport() {
  const reasons = [
    'Olämpligt innehåll',
    'Nakenhet eller sexuellt innehåll',
    'Hot eller trakasserier',
    'Spam eller reklam',
    'Personen ser ut att vara minderårig',
  ];
  openSheet('Rapportera personen', (body, close) => {
    body.append(el('p', { text: 'Vad var det som hände? Rapporten avslutar samtalet direkt.' }));
    const list = el('div', { class: 'opt-list' });
    for (const reason of reasons) {
      list.append(el('button', {
        class: 'opt',
        type: 'button',
        onclick: () => {
          close();
          toast('Tack. Personen är rapporterad och samtalet avslutades.', 3600);
          session.next();
        },
      }, el('span', { class: 'em', text: '🚩' }), el('span', { text: reason })));
    }
    body.append(list);
    body.append(el('button', {
      class: 'btn block',
      type: 'button',
      text: 'Avbryt',
      onclick: close,
    }));
  });
}

dom.btnReport.addEventListener('click', openReport);

/* ── sheets ────────────────────────────────────────────── */

function optRow(emoji, label, checked, onPick) {
  return el('button', {
    class: 'opt',
    type: 'button',
    role: 'radio',
    'aria-checked': String(checked),
    onclick: onPick,
  },
  el('span', { class: 'em', text: emoji }),
  el('span', { text: label }),
  el('span', { class: 'tick', text: '✓' }));
}

function openGender() {
  openSheet('Jag är', (body, close) => {
    body.append(el('h3', { text: 'Jag är' }));
    const own = el('div', { class: 'opt-list', role: 'radiogroup', 'aria-label': 'Jag är' });
    for (const gender of GENDERS) {
      own.append(optRow(gender.emoji, gender.name, prefs.gender === gender.id, () => {
        prefs.gender = gender.id;
        savePrefs(prefs);
        renderPrefs();
        session.updatePrefs();
        close();
      }));
    }
    body.append(own);

    body.append(el('h3', { text: 'Visa mig' }));
    const want = el('div', { class: 'opt-list', role: 'radiogroup', 'aria-label': 'Visa mig' });
    for (const option of WANTS) {
      want.append(optRow(option.emoji, option.name, prefs.want === option.id, () => {
        prefs.want = option.id;
        savePrefs(prefs);
        session.updatePrefs();
        close();
      }));
    }
    body.append(want);
    body.append(el('p', {
      class: 'note',
      text: 'Vi använder bara valet för att matcha dig. Det sparas i din webbläsare.',
    }));
  });
}

function openCountry() {
  openSheet('Land', (body, close) => {
    body.append(el('p', { text: 'Välj vilket land du helst vill prata med.' }));
    const grid = el('div', { class: 'country-grid' });
    for (const country of COUNTRIES) {
      grid.append(el('button', {
        class: 'opt',
        type: 'button',
        role: 'radio',
        'aria-checked': String(prefs.country === country.code),
        onclick: () => {
          prefs.country = country.code;
          savePrefs(prefs);
          renderPrefs();
          session.updatePrefs();
          close();
          toast(`Land: ${country.name}`, 1600);
        },
      },
      el('span', { class: 'em', text: country.flag }),
      el('span', { text: country.name })));
    }
    body.append(grid);
    body.append(el('p', {
      class: 'note',
      text: 'Hittar vi ingen i landet du valt letar vi i hela världen efter en stund.',
    }));
  });
}

function openRules({ startAfter = false } = {}) {
  const rules = [
    'Nakenhet och sexuellt innehåll',
    'Hat, hot och trakasserier',
    'Reklam, spam och bedrägerier',
    'Att visa minderåriga i olämpliga sammanhang',
  ];
  openSheet('Regler', (body, close) => {
    body.append(el('p', { text: 'NäraTV är för alla. Vi har nolltolerans mot:' }));
    body.append(el('ul', {}, rules.map((rule) => el('li', { text: rule }))));
    body.append(el('p', {
      text: 'Bryter du mot reglerna kan du bli blockerad. Rapportera alltid om något känns fel – rapporten avslutar samtalet direkt.',
    }));
    body.append(el('p', {
      class: 'note',
      text: 'Chatten kontrolleras automatiskt: sexuellt språk, hat och hot stoppas innan de skickas. Bilden kontrolleras bara i din webbläsare – upptäcks mycket hud döljs bilden, och inga bildrutor skickas någonstans.',
    }));
    body.append(el('p', {
      class: 'note',
      text: 'Du pratar alltid med en främling. Dela aldrig personuppgifter, betalningsuppgifter eller länkar.',
    }));
    body.append(el('button', {
      class: 'btn green block',
      type: 'button',
      text: prefs.acceptedRules ? 'Stäng' : 'Jag godkänner reglerna',
      onclick: () => {
        prefs.acceptedRules = true;
        savePrefs(prefs);
        close();
        if (startAfter) startCall();
      },
    }));
  });
}

function openProfile() {
  openSheet('Din profil', (body, close) => {
    const nameField = el('div', { class: 'field' },
      el('label', { text: 'Namn (valfritt)' }),
      el('input', { id: 'profileName', type: 'text', maxlength: '24', value: prefs.name, placeholder: 'Vad ska vi kalla dig?' }));
    body.append(nameField);
    body.append(el('p', {
      class: 'note',
      text: 'Namnet lämnar aldrig din webbläsare – andra ser dig som en främling.',
    }));

    body.append(el('h3', { text: 'Jag är' }));
    body.append(el('p', { text: `${findGender(prefs.gender).name} ${findGender(prefs.gender).emoji} · ${findCountry(prefs.country).flag} ${findCountry(prefs.country).name}` }));

    body.append(el('button', {
      class: 'btn green block',
      type: 'button',
      text: 'Spara',
      onclick: () => {
        prefs.name = body.querySelector('#profileName').value.trim().slice(0, 24);
        savePrefs(prefs);
        close();
        toast('Sparat');
      },
    }));
    body.append(el('button', {
      class: 'btn block',
      style: 'margin-top:8px;background:#eceef1;color:#17181a',
      type: 'button',
      text: 'Ändra jag är / visa mig',
      onclick: () => {
        close();
        setTimeout(openGender, 120);
      },
    }));
  });
}

async function openSettings() {
  const devices = await media.devices();
  openSheet('Inställningar', (body, close) => {
    body.append(el('h3', { text: 'Ljud och bild' }));
    const toggles = el('div', { class: 'opt-list' });
    toggles.append(el('button', {
      class: 'opt',
      type: 'button',
      'aria-checked': String(prefs.muted),
      onclick: (event) => {
        prefs.muted = media.setMuted(!media.muted);
        savePrefs(prefs);
        paintToggles();
        event.currentTarget.setAttribute('aria-checked', String(prefs.muted));
      },
    },
    el('span', { class: 'em', text: '🎙️' }),
    el('span', { text: 'Mikrofon av' }),
    el('span', { class: 'tick', text: '✓' })));

    toggles.append(el('button', {
      class: 'opt',
      type: 'button',
      'aria-checked': String(prefs.cameraOff),
      onclick: (event) => {
        prefs.cameraOff = media.setCameraOff(!media.cameraOff);
        savePrefs(prefs);
        paintToggles();
        event.currentTarget.setAttribute('aria-checked', String(prefs.cameraOff));
      },
    },
    el('span', { class: 'em', text: '📷' }),
    el('span', { text: 'Kamera av' }),
    el('span', { class: 'tick', text: '✓' })));
    body.append(toggles);

    if (devices.cameras.length > 1 || devices.microphones.length > 1) {
      body.append(el('h3', { text: 'Enheter' }));
      const cameraSelect = el('div', { class: 'field' },
        el('label', { text: 'Kamera' }),
        el('select', { id: 'pickCamera' },
          devices.cameras.map((device, index) =>
            el('option', { value: device.deviceId, selected: prefs.cameraId === device.deviceId },
              device.label || `Kamera ${index + 1}`))));
      const micSelect = el('div', { class: 'field' },
        el('label', { text: 'Mikrofon' }),
        el('select', { id: 'pickMic' },
          devices.microphones.map((device, index) =>
            el('option', { value: device.deviceId, selected: prefs.micId === device.deviceId },
              device.label || `Mikrofon ${index + 1}`))));
      body.append(cameraSelect, micSelect);
      body.append(el('button', {
        class: 'btn green block',
        type: 'button',
        text: 'Byt enhet',
        onclick: async () => {
          prefs.cameraId = body.querySelector('#pickCamera').value;
          prefs.micId = body.querySelector('#pickMic').value;
          savePrefs(prefs);
          close();
          try {
            const stream = await media.open({ videoDeviceId: prefs.cameraId, audioDeviceId: prefs.micId });
            await session.rtc?.replaceTracks?.(stream);
            session.emit('local', stream);
            toast('Enheterna är bytta');
          } catch (err) {
            showMediaError(err);
          }
        },
      }));
    }

    body.append(el('h3', { text: 'Testa' }));
    body.append(el('p', {
      class: 'note',
      text: 'Kameran kan vara blockerad i en inbäddad förhandsvisning. Öppna sidan i en egen flik om du inte får någon bild.',
    }));
    body.append(el('button', {
      class: 'btn block',
      style: 'margin-top:6px',
      type: 'button',
      text: 'Visa testbild i stället för kamera',
      onclick: () => {
        media.synthetic();
        session.emit('local', media.stream);
        close();
        toast('Testläge: animerad bild i stället för kamera', 2600);
      },
    }));
    body.append(el('button', {
      class: 'btn block',
      style: 'margin-top:8px;background:#eceef1;color:#17181a',
      type: 'button',
      text: 'Rensa sparade val',
      onclick: () => {
        clearPrefs();
        media.release();
        session.emit('local', null);
        close();
        toast('Sparade val är rensade');
      },
    }));
  });
}

function openMail() {
  openChat();
}

function openFavorites() {
  openSheet('Favoriter', (body) => {
    body.append(el('p', { text: 'Här hamnar personer du vill hitta tillbaka till.' }));
    body.append(el('p', {
      class: 'note',
      text: 'Vi sparar inga identiteter mellan samtalen – när du trycker på "Nästa" är nästa person en helt ny främling.',
    }));
  });
}

const sheetOpeners = {
  profile: openProfile,
  country: openCountry,
  rules: openRules,
  settings: openSettings,
  chat: openMail,
  favorites: openFavorites,
};

document.addEventListener('click', (event) => {
  const trigger = event.target.closest('[data-sheet]');
  if (!trigger) return;
  const opener = sheetOpeners[trigger.dataset.sheet];
  if (opener) {
    event.preventDefault();
    opener();
  }
});

dom.pickGender.addEventListener('click', openGender);
dom.pickCountry.addEventListener('click', openCountry);

/* ── keyboard ──────────────────────────────────────────── */

document.addEventListener('keydown', (event) => {
  if (event.target instanceof HTMLInputElement) return;
  if (event.key === 'Escape') {
    if (!$('#sheet').hidden) return;
    if (!dom.chatPanel.hidden) {
      dom.chatPanel.hidden = true;
      return;
    }
    if (session.state !== 'idle') {
      session.hangup();
      hideStage();
    }
    return;
  }
  if (event.key.toLowerCase() === 'n' && session.state === 'connected') {
    session.next();
  }
  if (event.key.toLowerCase() === 'm' && session.state !== 'idle') {
    prefs.muted = media.setMuted(!media.muted);
    savePrefs(prefs);
    paintToggles();
  }
});

/* ── boot ──────────────────────────────────────────────── */

async function boot() {
  window.__booted = true;
  renderPrefs();
  paintToggles();
  bindSheetDismiss();
  renderVideos();

  fetch('/api/stats')
    .then((res) => res.json())
    .then((data) => updateOnline(data.online ?? 0))
    .catch(() => {});

  signal.on('online', (msg) => updateOnline(msg.count ?? 0));
  signal.on('welcome', (msg) => updateOnline(msg.online ?? 0));

  signal.connect().catch(() => {
    toast('Ingen kontakt med servern – försök igen om en stund.', 4000);
  });

  window.addEventListener('beforeunload', () => {
    media.release();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && session.state !== 'idle' && !signal.ready) {
      signal.connect().catch(() => {});
    }
  });
}

boot();
