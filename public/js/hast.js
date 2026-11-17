/* =====================================================================
   Hästarna – travbanan i spelhallen.

   Åtta hästar med fasta odds. Man väljer häst, lägger en insats och trycker
   på start; loppet ritas på banan och vinsten betalas ut direkt.

   Hela loppet avgörs av servern (POST /api/hast/race): den drar vinnaren med
   samma vikter som oddsen anger, drar insatsen och betalar ut vinsten.
   Klienten får en färdig ordning att rita, så det går inte att välja häst
   efter målgång eller hitta på en vinst i webbläsaren.

   Sannolikheten för varje häst är (1/odds) delat med summan av alla (1/odds),
   och summan 1/4,5 + 1/6 + … + 1/45 = 0,748 ger 133,7 % tillbaka per satsad
   krona – spelaren går alltså plus över tid, precis som i slotsen.
   ===================================================================== */

import { registerView, state, api, sfx, toast, kr, esc, updateBalanceUI } from './core.js';

const RACE_BASE_MS = 3600;   // vinnaren i mål efter så här lång tid
const RACE_GAP_MS = 300;     // varje placering bakom vinnaren
const HISTORY_MAX = 5;

const game = {
  horses: [],
  rtp: 0,
  min: 10,
  max: 500,
  bet: 25,
  pick: null,
  phase: 'betting', // betting | racing | done
  result: null,
  history: [],
  loading: false
};

/* num() avrundar till heltal, men odds och procent har decimaler. */
const fmtOdds = (n) => String(Math.round((Number(n) || 0) * 100) / 100).replace('.', ',');

/* ------------------------------ Hämtning ------------------------------ */

async function loadBook(root) {
  if (game.loading) return;
  game.loading = true;
  try {
    const data = await api.hast();
    game.horses = Array.isArray(data.horses) ? data.horses : [];
    game.rtp = Number(data.rtp) || 0;
    game.min = Math.max(1, Math.round(Number(data.min) || 10));
    game.max = Math.max(game.min, Math.round(Number(data.max) || 500));
    game.bet = Math.max(game.min, Math.min(game.max, Math.round(Number(data.stake) || game.bet)));
    if (!game.horses.some((h) => h.id === game.pick)) game.pick = game.horses[0]?.id || null;
  } catch (err) {
    toast(err.message || 'Kunde inte hämta hästarna', 'bad');
  }
  game.loading = false;
  render(root);
}

const horseById = (id) => game.horses.find((h) => h.id === id) || null;

/* ------------------------------ Loppet ------------------------------ */

/**
 * Ritar loppet. Servern har redan bestämt ordningen, så vinnaren får
 * kortast tid till mål och de andra kommer efter i den ordningen.
 */
function animateRace(root, result) {
  const order = Array.isArray(result.order) && result.order.length ? result.order : game.horses.map((h) => h.id);
  const elapsed = new Map();
  order.forEach((id, i) => elapsed.set(id, RACE_BASE_MS + i * RACE_GAP_MS + Math.random() * 140));

  const runners = new Map();
  root.querySelectorAll('[data-horse]').forEach((el) => {
    const horse = el.querySelector('.hst-horse');
    if (horse) runners.set(el.dataset.horse, horse);
  });

  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const raf =
    typeof requestAnimationFrame === 'function'
      ? (cb) => requestAnimationFrame(cb)
      : (cb) => setTimeout(() => cb(Date.now()), 16);

  return new Promise((resolve) => {
    const step = () => {
      /* Vyn kan ha bytts ut mitt i loppet. */
      if (!document.body.contains(root)) return resolve();
      const t = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started;
      let finished = true;

      order.forEach((id, i) => {
        const goal = elapsed.get(id) || RACE_BASE_MS;
        const p = Math.min(1, t / goal);
        if (p < 1) finished = false;
        const horse = runners.get(id);
        if (!horse) return;
        const lane = horse.parentElement;
        const span = Math.max(0, (lane?.clientWidth || 520) - 36);
        /* Liten vaggning så det ser ut som en häst och inte en glidare. */
        const wobble = p < 1 ? 1 + Math.sin(t / 160 + i * 1.7) * 0.02 : 1;
        const x = Math.round(Math.min(span, p * span * wobble));
        horse.style.transform = `translate3d(${x}px,0,0)`;
        horse.classList.toggle('is-running', p < 1);
      });

      if (finished) resolve();
      else raf(step);
    };
    raf(step);
  });
}

async function race(root) {
  if (game.phase !== 'betting') return;
  const horse = horseById(game.pick);
  if (!horse) return toast('Välj en häst först', 'bad');
  const balance = state.player?.balance ?? 0;
  if (game.bet <= 0) return toast('Lägg en insats först', 'bad');
  if (game.bet < game.min) return toast(`Minsta insats är ${kr(game.min)}`, 'bad');
  if (game.bet > game.max) return toast(`Högsta insats är ${kr(game.max)}`, 'bad');
  if (game.bet > balance) return toast('Du har inte tillräckligt med spelmynt', 'bad');

  game.phase = 'racing';
  game.result = null;
  renderActions(root);
  renderStatus(root, `Loppet är igång – ${horse.name} är din häst`);
  sfx.spin();

  let result;
  try {
    result = await api.hastRace(horse.id, game.bet);
  } catch (err) {
    game.phase = 'betting';
    render(root);
    return toast(err.message, 'bad');
  }

  await animateRace(root, result);

  game.result = result;
  game.phase = 'done';
  game.history.unshift(result);
  game.history = game.history.slice(0, HISTORY_MAX);
  if (result.won) sfx.win();
  else sfx.lose();
  /* Banan behåller målpositionerna – bara panelerna ritas om. */
  render(root, { track: false });
}

/* ------------------------------ Rendering ------------------------------ */

function renderStatus(root, text) {
  const el = root.querySelector('#hst-status');
  if (el) el.textContent = text;
}

function renderTrack(root) {
  const track = root.querySelector('#hst-track');
  if (!track) return;
  track.innerHTML = game.horses
    .map((h) => {
      const picked = h.id === game.pick;
      return `<div class="hst-lane${picked ? ' is-picked' : ''}" data-horse="${esc(h.id)}" role="button" tabindex="0">
        <span class="hst-lane__no">${h.no}</span>
        <span class="hst-lane__silk" style="background:${esc(h.color)}"></span>
        <span class="hst-lane__name">${esc(h.name)}</span>
        <span class="hst-lane__odds">${fmtOdds(h.odds)}×</span>
        <div class="hst-run">
          <span class="hst-horse" style="--silk:${esc(h.color)}">🐎</span>
          <span class="hst-finish">🏁</span>
        </div>
      </div>`;
    })
    .join('');

  track.querySelectorAll('[data-horse]').forEach((el) => {
    const pick = () => {
      if (game.phase !== 'betting') return;
      game.pick = el.dataset.horse;
      sfx.click();
      render(root);
    };
    el.addEventListener('click', pick);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        pick();
      }
    });
  });
}

function renderBetting(root) {
  const box = root.querySelector('#hst-bet');
  if (!box) return;
  const horse = horseById(game.pick);
  const balance = state.player?.balance ?? 0;
  const betting = game.phase === 'betting';
  const potential = horse ? Math.round(game.bet * horse.odds) : 0;

  box.innerHTML = `
    <div class="hst-pick">
      ${
        horse
          ? `<span class="hst-pick__silk" style="background:${esc(horse.color)}"></span>
             <div>
               <b>${esc(horse.name)}</b>
               <span class="tiny muted">${fmtOdds(horse.odds)}× · vinstchans ${fmtOdds(horse.percent)} %</span>
             </div>`
          : '<span class="tiny muted">Ingen häst vald</span>'
      }
    </div>

    <div class="bet-field" style="margin-top:12px">
      <span class="bet-field__label">Insats</span>
      <div class="bet-field__row">
        <input class="bet-field__input" id="hst-bet-input" type="number" inputmode="numeric"
               min="${game.min}" max="${game.max}" step="${game.min}" value="${game.bet}"
               ${betting ? '' : 'disabled'} />
        <span class="bet-field__unit">kr</span>
        <button class="chip-mini" data-bet-mult="0.5" ${betting ? '' : 'disabled'}>½</button>
        <button class="chip-mini" data-bet-mult="2" ${betting ? '' : 'disabled'}>2×</button>
        <button class="chip-mini" data-bet-max="1" ${betting ? '' : 'disabled'}>Max</button>
      </div>
    </div>

    <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:10px">
      <span class="mini-pill">Min <strong>${kr(game.min)}</strong></span>
      <span class="mini-pill">Max <strong>${kr(game.max)}</strong></span>
      <span class="mini-pill">Saldo <strong>${kr(balance)}</strong></span>
      <span class="mini-pill">Tillbaka <strong>${fmtOdds(game.rtp)} %</strong></span>
    </div>

    <p class="tiny muted" style="margin-top:10px">
      Vinner hästen får du <strong>${kr(potential)}</strong> tillbaka på ${kr(game.bet)}.
      Oddsen är fasta – turen rör dem inte.
    </p>`;

  box.querySelector('#hst-bet-input')?.addEventListener('change', (e) => {
    if (game.phase !== 'betting') return;
    game.bet = clampBet(Number(e.target.value));
    sfx.click();
    render(root);
  });
  box.querySelectorAll('[data-bet-mult]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (game.phase !== 'betting') return;
      game.bet = clampBet(game.bet * (Number(btn.dataset.betMult) || 1));
      sfx.chip();
      render(root);
    });
  });
  box.querySelectorAll('[data-bet-max]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (game.phase !== 'betting') return;
      const balance2 = state.player?.balance ?? 0;
      game.bet = clampBet(Math.min(balance2, game.max));
      sfx.chip();
      render(root);
    });
  });
  renderActions(root);
}

function clampBet(value) {
  const balance = state.player?.balance ?? 0;
  const rounded = Math.max(0, Math.round(Number(value) || 0));
  return Math.max(0, Math.min(rounded, balance, game.max));
}

function renderActions(root) {
  const box = root.querySelector('#hst-actions');
  if (!box) return;
  const horse = horseById(game.pick);
  if (game.phase === 'betting') {
    box.innerHTML = `<button class="btn btn--primary btn--block" id="hst-start" ${
      horse && game.bet > 0 ? '' : 'disabled'
    }>🏁 Starta loppet (${kr(game.bet)})</button>`;
    box.querySelector('#hst-start')?.addEventListener('click', () => race(root));
  } else if (game.phase === 'racing') {
    box.innerHTML = `<button class="btn btn--primary btn--block" disabled>🐎 Loppet pågår …</button>`;
  } else {
    box.innerHTML = `
      <button class="btn btn--primary btn--block" id="hst-again">🏁 Nytt lopp (${kr(game.bet)})</button>
      <button class="btn btn--ghost btn--block" id="hst-change" style="margin-top:8px">↺ Ändra häst och insats</button>`;
    box.querySelector('#hst-again')?.addEventListener('click', () => {
      game.phase = 'betting';
      game.result = null;
      render(root);
      race(root);
    });
    box.querySelector('#hst-change')?.addEventListener('click', () => {
      game.phase = 'betting';
      game.result = null;
      sfx.click();
      render(root);
    });
  }
}

function renderResult(root) {
  const box = root.querySelector('#hst-result');
  if (!box) return;
  const r = game.result;
  if (!r) {
    box.innerHTML = '';
    return;
  }
  const mine = horseById(r.betOn);
  const winner = horseById(r.winner);
  box.innerHTML = `<div class="hst-result ${r.won ? 'is-win' : 'is-loss'}">
      <span class="hst-result__icon">${r.won ? '🏆' : '🐎'}</span>
      <div>
        <b>${r.won ? 'Vinst!' : 'Ingen vinst'}</b>
        <span>${esc(r.winnerName)} vann loppet. ${mine ? esc(mine.name) : 'Din häst'} kom ${r.placing}:a.</span>
      </div>
      <div class="hst-result__money">
        <b>${r.won ? '+' + kr(r.payout) : '−' + kr(r.stake)}</b>
        <span>${winner ? fmtOdds(winner.odds) + '×' : ''}</span>
      </div>
    </div>`;

  renderStatus(
    root,
    r.won
      ? `🏆 ${r.winnerName} vann – du fick ${kr(r.payout)}`
      : `🏁 ${r.winnerName} vann – ${mine ? mine.name : 'din häst'} kom ${r.placing}:a`
  );
}

function renderHistory(root) {
  const box = root.querySelector('#hst-history');
  if (!box) return;
  if (!game.history.length) {
    box.innerHTML = '<p class="tiny muted">Inga lopp än – ditt första lopp hamnar här.</p>';
    return;
  }
  box.innerHTML = game.history
    .map((r) => `<div class="hst-hist">
        <span class="hst-hist__name">${esc(r.winnerName)}</span>
        <span class="tiny muted">din: ${esc(horseById(r.betOn)?.name || '–')} (${r.placing}:a)</span>
        <b class="${r.won ? 'is-plus' : 'is-minus'}">${r.won ? '+' : '−'}${kr(r.won ? r.payout : r.stake)}</b>
      </div>`)
    .join('');
}

/**
 * Ritar om vyn. Banan byggs bara om när den ska nollställas – efter målgång
 * behåller hästarna sina positioner så man ser hur loppet slutade.
 */
function render(root, opts = {}) {
  root.querySelector('#hst-horses')?.classList.toggle('is-racing', game.phase === 'racing');
  const chip = root.querySelector('#hst-balance-chip b');
  if (chip) chip.textContent = kr(state.player?.balance ?? 0);
  if (opts.track !== false) renderTrack(root);
  renderBetting(root);
  renderResult(root);
  renderHistory(root);
  updateBalanceUI();
}

/* ------------------------------ Vyn ------------------------------ */

function renderHast(root) {
  game.phase = 'betting';
  game.result = null;

  root.innerHTML = `
    <div class="wrap">
      <div class="casino-top">
        <div class="casino-top__title">
          <h1>Hästarna</h1>
          <p>Åtta hästar, fasta odds och ett lopp på några sekunder.</p>
        </div>
        <div style="flex:1"></div>
        <div class="row" style="gap:8px;flex-wrap:wrap">
          <span class="chip chip--gold">Tillbaka <b>${fmtOdds(game.rtp)} %</b></span>
          <span class="chip" id="hst-balance-chip">Saldo <b>${kr(state.player?.balance ?? 0)}</b></span>
        </div>
      </div>

      <div class="hst-layout">
        <div class="panel hst-track-panel">
          <div class="hst-track" id="hst-track"></div>
          <div class="hst-status" id="hst-status">Välj häst och insats – tryck sedan på start.</div>
          <div id="hst-result"></div>
        </div>

        <aside class="hst-side">
          <div class="panel" style="padding:16px" id="hst-horses">
            <h3 style="font-size:15px">Ditt spel</h3>
            <div id="hst-bet" style="margin-top:10px"></div>
            <div id="hst-actions" style="margin-top:12px"></div>
          </div>

          <div class="panel" style="padding:16px;margin-top:14px">
            <h3 style="font-size:15px">Senaste loppen</h3>
            <div id="hst-history" style="margin-top:10px"></div>
          </div>

          <div class="disclaimer" style="margin-top:14px">
            <span>🐎</span>
            <div><strong>Servern håller i tömmarna.</strong> Vinnaren dras och vinsten betalas ut på
              servern – banan ritar bara loppet. Oddsen är fasta och ger
              <strong>${fmtOdds(game.rtp)} %</strong> tillbaka i snitt.</div>
          </div>
        </aside>
      </div>
    </div>`;

  render(root);
  loadBook(root);
}

registerView('hast', renderHast);
