/* =====================================================================
   Ballistik – gratis plinko.

   En boll släpps från skjutaren högst upp, studsar genom pinnarna och
   landar i ett av nio fack. Facken längst ut ger mest poäng, mitten minst.

   Spelet kostar inga mynt och betalar inte ut något: inget saldo rörs,
   ingen insats dras och inget sparas på servern. Poäng, antal bollar och
   bästa boll sparas bara på enheten (localStorage).

   Allt ritas med div-element i stället för canvas, så spelet fungerar i
   alla miljöer (och går att testa utan canvas).
   ===================================================================== */

import { registerView, sfx, storage, num } from './core.js';

export const BALLISTIK = {
  W: 720,           // spelplanens bredd i spelkoordinater
  H: 530,
  rows: 9,          // antal pinnrader
  gap: 64,          // avstånd mellan pinnarna (och fackens bredd)
  topY: 78,         // första raden
  rowGap: 38,
  pegR: 6,
  ballR: 9,
  gravity: 1500,
  bounce: 0.42,     // hur mycket bollen studsar mot en pinne
  wallBounce: 0.4,
  kick: 26,         // liten slumpknuff i sidled vid varje träff
  maxVy: 1600,
  maxVx: 700,
  pocketTop: 414,
  aimFrom: 338,     // skjutarens ytterlägen
  aimTo: 382,
  aimSpeed: 46,     // px per sekund
  maxBalls: 16,     // samtidigt studsande bollar
  fixedStep: 1 / 180
};

/* Poäng per fack, vänster till höger. Ytterfacken är svårast att nå. */
export const POCKETS = [100, 60, 30, 15, 5, 15, 30, 60, 100];

const STORE_KEY = 'ph.ballistik';

const pocketLeft = (cfg = BALLISTIK) => cfg.W / 2 - (POCKETS.length * cfg.gap) / 2;

/** Pinnarnas positioner: rad i har i + 2 pinnar, rad 0 två stycken. */
export function buildPegs(cfg = BALLISTIK) {
  const pegs = [];
  const mid = cfg.W / 2;
  for (let row = 0; row < cfg.rows; row += 1) {
    const count = row + 2;
    const y = cfg.topY + row * cfg.rowGap;
    for (let i = 0; i < count; i += 1) {
      pegs.push({ x: Math.round(mid + (i - (count - 1) / 2) * cfg.gap), y, row });
    }
  }
  return pegs;
}

/** Vilket fack ligger x i? 0 = längst till vänster. */
export function pocketIndex(x, cfg = BALLISTIK) {
  const left = pocketLeft(cfg);
  const idx = Math.floor((x - left) / cfg.gap);
  return Math.max(0, Math.min(POCKETS.length - 1, idx));
}

/** Bollen på väg ned: tyngd, studs mot pinnar och väggar. Ren fysik. */
export function stepBall(ball, pegs, dt, cfg = BALLISTIK) {
  ball.vy = Math.min(cfg.maxVy, ball.vy + cfg.gravity * dt);
  ball.x += ball.vx * dt;
  ball.y += ball.vy * dt;

  const left = pocketLeft(cfg) + cfg.ballR;
  const right = pocketLeft(cfg) + POCKETS.length * cfg.gap - cfg.ballR;
  if (ball.x < left) {
    ball.x = left;
    ball.vx = Math.abs(ball.vx) * cfg.wallBounce;
  } else if (ball.x > right) {
    ball.x = right;
    ball.vx = -Math.abs(ball.vx) * cfg.wallBounce;
  }

  const reach = cfg.ballR + cfg.pegR;
  for (let i = 0; i < pegs.length; i += 1) {
    const peg = pegs[i];
    if (Math.abs(peg.y - ball.y) > reach + 2) continue;
    const dx = ball.x - peg.x;
    const dy = ball.y - peg.y;
    const dist = Math.hypot(dx, dy);
    if (dist >= reach || dist === 0) continue;

    const nx = dx / dist;
    const ny = dy / dist;
    ball.x = peg.x + nx * reach;
    ball.y = peg.y + ny * reach;

    const along = ball.vx * nx + ball.vy * ny;
    if (along < 0) {
      ball.vx -= (1 + cfg.bounce) * along * nx;
      ball.vy -= (1 + cfg.bounce) * along * ny;
      /* En liten knuff i sidled gör att två likadana släpp inte ger
         exakt samma väg genom pinnarna. */
      ball.vx += (Math.random() - 0.5) * cfg.kick;
    }
  }

  ball.vx = Math.max(-cfg.maxVx, Math.min(cfg.maxVx, ball.vx));
  return ball.y >= cfg.pocketTop;
}

/** Skjutarens läge: en triangelvåg mellan aimFrom och aimTo. */
export function launcherX(t, cfg = BALLISTIK) {
  const span = cfg.aimTo - cfg.aimFrom;
  const period = (span * 2) / cfg.aimSpeed;
  const p = period > 0 ? (t % period) / period : 0;
  const wave = p < 0.5 ? p * 2 : 2 - p * 2;
  return cfg.aimFrom + wave * span;
}

/* ------------------------------ Sparade poäng ------------------------------ */

function loadStats() {
  const raw = storage.get(STORE_KEY, null) || {};
  const pockets = Array.isArray(raw.pockets) ? raw.pockets.slice(0, POCKETS.length) : [];
  while (pockets.length < POCKETS.length) pockets.push(0);
  return {
    points: Number(raw.points) || 0,
    drops: Number(raw.drops) || 0,
    best: Number(raw.best) || 0,
    pockets: pockets.map((n) => Number(n) || 0)
  };
}

function saveStats(stats) {
  storage.set(STORE_KEY, stats);
}

/* ------------------------------ Vyn ------------------------------ */

function renderBallistik(root) {
  const cfg = BALLISTIK;
  const pegs = buildPegs(cfg);
  const left = pocketLeft(cfg);
  let stats = loadStats();
  let aimT = 0;

  root.innerHTML = `
    <div class="wrap">
      <div class="casino-top">
        <div class="casino-top__title">
          <h1>Ballistik</h1>
          <p>Släpp bollen och se var den landar. Gratis – inga mynt, ingen insats.</p>
        </div>
        <div style="flex:1"></div>
        <div class="row" style="gap:8px;flex-wrap:wrap">
          <span class="chip chip--gold">Poäng <b id="bl-points">0</b></span>
          <span class="chip">Bollar <b id="bl-drops">0</b></span>
          <span class="chip chip--mint">Bästa boll <b id="bl-best">0</b></span>
        </div>
      </div>

      <div class="bl-layout">
        <div class="panel bl-board" style="padding:14px">
          <div class="bl-stage-wrap" id="bl-wrap">
            <div class="bl-stage" id="bl-stage">
              <div class="bl-aim" id="bl-aim"></div>
              <div class="bl-launcher" id="bl-launcher"></div>
            </div>
          </div>
          <div class="bl-controls">
            <button class="btn btn--primary" id="bl-drop">Släpp boll</button>
            <button class="btn btn--ghost" id="bl-drop5">Släpp 5</button>
            <button class="btn btn--ghost" id="bl-reset">Nollställ</button>
            <span class="bl-hint tiny muted">Mellanrum = släpp</span>
          </div>
        </div>

        <aside class="bl-side">
          <div class="panel" style="padding:18px">
            <h3 style="font-size:15px">Facken</h3>
            <p class="tiny muted" style="margin-top:4px">
              Ytterfacken är svårast att nå och ger flest poäng. Mitten ger minst.
            </p>
            <div class="bl-pockets" id="bl-pocket-list"></div>
          </div>

          <div class="panel" style="padding:18px;margin-top:14px">
            <div class="row row--between" style="gap:10px">
              <h3 style="font-size:15px">Dina släpp</h3>
              <span class="tiny muted" id="bl-total">0 bollar</span>
            </div>
            <div class="bl-bars" id="bl-bars"></div>
          </div>

          <div class="disclaimer" style="margin-top:14px">
            <span>🎯</span>
            <div><strong>Gratis spel.</strong> Ballistik kostar inga mynt och betalar inte ut något –
              saldot rör sig inte. Poängen sparas bara på den här enheten.</div>
          </div>
        </aside>
      </div>
    </div>`;

  const stage = root.querySelector('#bl-stage');
  const wrap = root.querySelector('#bl-wrap');
  const aimEl = root.querySelector('#bl-aim');
  const launcherEl = root.querySelector('#bl-launcher');

  /* Pinnar och fack ritas en gång. */
  stage.insertAdjacentHTML(
    'beforeend',
    pegs.map((p) => `<span class="bl-peg" style="left:${p.x}px;top:${p.y}px"></span>`).join('')
  );

  stage.insertAdjacentHTML(
    'beforeend',
    POCKETS.map((value, i) => {
      const tier = value >= 100 ? 1 : value >= 60 ? 2 : value >= 30 ? 3 : value >= 15 ? 4 : 5;
      return `<div class="bl-pocket bl-pocket--${tier}" data-pocket="${i}" style="left:${
        left + i * cfg.gap
      }px;top:${cfg.pocketTop}px;width:${cfg.gap}px">
        <b>${value}</b>
        <span>${value === 100 ? 'ytter' : value === 5 ? 'mitt' : ''}</span>
      </div>`;
    }).join('')
  );

  /* Facklistan i sidopanelen. */
  root.querySelector('#bl-pocket-list').innerHTML = POCKETS.map(
    (value, i) => `<div class="bl-pocket-row" data-row="${i}">
        <span class="bl-pocket-row__dot" data-tier="${
          value >= 100 ? 1 : value >= 60 ? 2 : value >= 30 ? 3 : value >= 15 ? 4 : 5
        }"></span>
        <span class="bl-pocket-row__name">Fack ${i + 1}</span>
        <b>${value} p</b>
        <span class="bl-pocket-row__count" data-count="${i}">0</span>
      </div>`
  ).join('');

  function paintStats() {
    root.querySelector('#bl-points').textContent = num(stats.points);
    root.querySelector('#bl-drops').textContent = num(stats.drops);
    root.querySelector('#bl-best').textContent = num(stats.best);
    root.querySelector('#bl-total').textContent =
      stats.drops === 1 ? '1 boll' : `${num(stats.drops)} bollar`;
    const max = Math.max(1, ...stats.pockets);
    root.querySelector('#bl-bars').innerHTML = stats.pockets
      .map(
        (count, i) => `<div class="bl-bar" title="Fack ${i + 1}: ${count}">
          <span style="height:${Math.round((count / max) * 100)}%"></span>
          <b>${count}</b>
        </div>`
      )
      .join('');
    stats.pockets.forEach((count, i) => {
      const cell = root.querySelector(`[data-count="${i}"]`);
      if (cell) cell.textContent = count;
    });
  }

  paintStats();

  /* Skalan: spelplanen är lika bred som rutan den ligger i. */
  function fit() {
    const width = wrap.clientWidth || cfg.W;
    const scale = Math.min(1, width / cfg.W);
    stage.style.transform = `scale(${scale})`;
    wrap.style.height = `${Math.round(cfg.H * scale)}px`;
  }
  fit();
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => fit());
    ro.observe(wrap);
  } else {
    window.addEventListener('resize', fit);
  }

  /* ------------------------------ Spelloopen ------------------------------ */

  const balls = [];
  let clock = 0;
  let acc = 0;
  let last = 0;
  let raf = null;
  let alive = true;

  function spawn() {
    if (!alive || balls.length >= cfg.maxBalls) return;
    const x = launcherX(clock, cfg);
    const ball = { x, y: 44, vx: (Math.random() - 0.5) * 60, vy: 40, landed: false, born: Date.now() };
    const el = document.createElement('span');
    el.className = 'bl-ball';
    el.style.left = '0px';
    el.style.top = '0px';
    stage.appendChild(el);
    balls.push({ ball, el });
    sfx.click();
    moveBall(balls[balls.length - 1]);
  }

  function moveBall(entry) {
    entry.el.style.transform = `translate3d(${entry.ball.x - cfg.ballR}px,${
      entry.ball.y - cfg.ballR
    }px,0)`;
  }

  function land(entry) {
    const { ball, el } = entry;
    ball.landed = true;
    const index = pocketIndex(ball.x, cfg);
    const points = POCKETS[index];

    stats.points += points;
    stats.drops += 1;
    stats.best = Math.max(stats.best, points);
    stats.pockets[index] += 1;
    saveStats(stats);
    paintStats();

    el.classList.add('is-landed');
    const pocketEl = root.querySelector(`[data-pocket="${index}"]`);
    if (pocketEl) {
      pocketEl.classList.add('is-hit');
      setTimeout(() => pocketEl.classList.remove('is-hit'), 420);
    }
    if (points >= 100) sfx.win();
    else if (points >= 30) sfx.chip();
    else sfx.deal();

    entry.landedAt = Date.now();
  }

  function tick(dt) {
    clock += dt;
    for (let i = balls.length - 1; i >= 0; i -= 1) {
      const entry = balls[i];
      if (!entry.ball.landed) {
        const done = stepBall(entry.ball, pegs, dt, cfg);
        moveBall(entry);
        /* En boll som ligger och vippar på en pinne får inte hänga kvar. */
        if (done || Date.now() - entry.ball.born > 12000) {
          if (!done) entry.ball.y = cfg.pocketTop;
          land(entry);
        }
      } else if (Date.now() - entry.landedAt > 520) {
        entry.el.remove();
        balls.splice(i, 1);
      }
    }
  }

  function drawAim() {
    const x = launcherX(clock, cfg);
    aimEl.style.transform = `translate3d(${x - 3}px,0,0)`;
    launcherEl.style.transform = `translate3d(${x - 11}px,0,0)`;
  }

  /* rAF finns i alla webbläsare men inte i varje testmiljö. */
  const rafFn =
    typeof requestAnimationFrame === 'function'
      ? (cb) => requestAnimationFrame(cb)
      : (cb) => setTimeout(() => cb(Date.now()), 16);
  const cafFn =
    typeof cancelAnimationFrame === 'function' ? (id) => cancelAnimationFrame(id) : (id) => clearTimeout(id);

  function frame(ts) {
    if (!alive || !document.body.contains(stage)) {
      stop();
      return;
    }
    const now = ts || Date.now();
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
    last = now;
    acc += dt;
    let guard = 0;
    while (acc >= cfg.fixedStep && guard < 40) {
      tick(cfg.fixedStep);
      acc -= cfg.fixedStep;
      guard += 1;
    }
    if (guard >= 40) acc = 0;
    drawAim();
    raf = rafFn(frame);
  }

  function stop() {
    if (!alive) return;
    alive = false;
    if (raf) cafFn(raf);
    raf = null;
    if (document.onkeydown === onKey) document.onkeydown = null;
  }

  function onKey(e) {
    if (e.code === 'Space' || e.key === ' ') {
      e.preventDefault();
      spawn();
    }
  }

  root.querySelector('#bl-drop').addEventListener('click', () => spawn());
  root.querySelector('#bl-drop5').addEventListener('click', () => {
    for (let i = 0; i < 5; i += 1) setTimeout(() => spawn(), i * 110);
  });
  root.querySelector('#bl-reset').addEventListener('click', () => {
    stats = { points: 0, drops: 0, best: 0, pockets: POCKETS.map(() => 0) };
    saveStats(stats);
    paintStats();
    for (const entry of balls) entry.el.remove();
    balls.length = 0;
    sfx.click();
  });

  document.onkeydown = onKey;
  drawAim();
  raf = rafFn(frame);
}

registerView('ballistik', renderBallistik);
