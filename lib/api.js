'use strict';

/**
 * Spellogiken/API:t. Delas av den lokala servern (filbaserad lagring)
 * och Vercel-funktionen (Supabase-lagring).
 */

const crypto = require('crypto');
const sports = require('./sports');

/* Högsta insats och högsta enskilda vinst: en biljard (1 000 000 000 000 000).
   Man får alltså satsa hela sitt saldo, hur stort det än har blivit. */
const MAX_STAKE = 1000000000000000;
const CREDIT_MAX = MAX_STAKE;

const DEFAULT_SETTINGS = {
  minBet: 10,
  maxBet: MAX_STAKE,
  startBalance: 2500,
  blackjackPayout: 1.5,
  dealerHitsSoft17: false,
  mercifulDealer: true,
  doubleAfterSplit: true,
  slotLuck: 0.7,
  videoPokerLuck: 1,
  scratchLuck: 1,
  rouletteLuck: 1,
  quizReward: 25,
  dailyBonus: 500,
  maintenance: false,
  banner: '',
  sportEnabled: true,
  sportMargin: 6,
  sportMaxStake: MAX_STAKE,
  rubberBand: true,
  sportsApiKey: '',
  sportsSource: 'auto'
};

/* Fält som aldrig får skickas ut till klienten. */
const SECRET_SETTINGS = ['sportsApiKey'];

/* Det gamla taket som klippte stora vinster innan det togs bort. Servern
   sparade bara det klippta beloppet, så det går inte att räkna fram exakt
   hur stor vinsten var. Vi kan däremot hitta varje klippt vinst (beloppet
   ligger exakt på taket) och betala ut kompensation för den. */
const LEGACY_WIN_CAP = 250000;

/* Taket togs bort 2026-11-03 08:50 UTC. Vinster efter det kan inte ha
   klippts, så bara äldre vinster räknas som kompensationsgrund. */
const LEGACY_CAP_REMOVED_AT = Date.UTC(2026, 10, 3, 8, 50, 0);

/* Hemlig kod för roulettens kontrollpanel. Den gäller bara roulette och
   öppnar en panel där admin kan tvinga en spelares nästa snurr att bli en
   förlust. Koden är frivillig att byta här – klienten har samma siffror. */
const ROULETTE_CODE = '333333';

/* En tvingad förlust gäller bara en snurr och bara en stund. */
const RIG_TTL_MS = 15 * 60 * 1000;

/* Kontrollrummet rör bara spelare som är online – de som varit inne i
   appen de senaste två minuterna. Appen pingar /api/me varje minut, så en
   öppen flik räknas som online även om spelaren inte klickat på ett tag. */
const ONLINE_MS = 2 * 60 * 1000;

/* ------------------------------ anti-fusk ------------------------------

   Klienten får aldrig bestämma vad en vinst är värd. Varje insats får ett
   kvitto av servern, och en vinst betalas bara ut mot ett kvitto som hör till
   spelaren och insatsen – och aldrig mer än spelets egna odds kan ge för just
   den insatsen. Ärliga vinster, även stora, betalas ut i sin helhet; det är
   bara belopp som reglerna inte kan producera som klipps och flaggas. */
const ANTI_TICKET_MS = 15 * 60 * 1000; // ett kvitto gäller i femton minuter
const ANTI_TICKETS_MAX = 40; // sparade kvitton per spelare
const ANTI_FLAGS_MAX = 200;
const QUIZ_CREDIT_MAX = 400;

/* Hur många gånger insatsen en vinst högst får vara. Taken är räknade från
   spelens egna regler med turen på max, med marginal – en ärlig vinst ligger
   alltid under dem, annars hade riktiga storvinster klippts. */
const ANTI_MAX_MULT = {
  blackjack: 16,
  slots: 1200,
  videopoker: 1000,
  scratch: 60,
  revolver: 30,
  roulette: 160,
  roulettebord: 40,
  other: 50
};

/* Spel som betalar ut vid sidan av /api/bet (egen serverberäkning). */
const ANTI_SELF_SETTLED = new Set(['roulettebord', 'finns', 'inposter', 'sport', 'quiz', 'bonus', 'admin', 'konto']);

/* Hästarna på travbanan. Oddsen är fasta och sannolikheten räknas fram ur
   dem, så spelet betalar tillbaka summan av 1/odds = 133,7 % i snitt.
   Turen (gummibandet) rör inte hästarna – det som står på hästen betalas ut. */
const HAST_HORSES = [
  { id: 'askan', name: 'Åskan', emoji: '🐎', color: '#e7c46a', odds: 4.5 },
  { id: 'nordanvind', name: 'Nordanvind', emoji: '🐎', color: '#3ddc97', odds: 6 },
  { id: 'silverpil', name: 'Silverpil', emoji: '🐎', color: '#8ab4ff', odds: 9 },
  { id: 'krut', name: 'Krut', emoji: '🐎', color: '#ff8a5c', odds: 12 },
  { id: 'mansken', name: 'Månsken', emoji: '🐎', color: '#d7a3ff', odds: 15 },
  { id: 'tummeliten', name: 'Tummeliten', emoji: '🐎', color: '#7ee0ff', odds: 22 },
  { id: 'vildvittra', name: 'Vildvittra', emoji: '🐎', color: '#ff92b8', odds: 33 },
  { id: 'yrvader', name: 'Yrväder', emoji: '🐎', color: '#c9d1d9', odds: 45 }
];

const HAST_BOOK_SUM = HAST_HORSES.reduce((sum, h) => sum + 1 / h.odds, 0);
const HAST_RTP = 1 / HAST_BOOK_SUM;
const HAST_BOOK = HAST_HORSES.map((h) => ({ ...h, chance: 1 / h.odds / HAST_BOOK_SUM }));

const uid = (bytes = 12) => crypto.randomBytes(bytes).toString('hex');
const now = () => Date.now();
const hashPin = (pin, salt) => crypto.createHash('sha256').update(salt + '::' + pin).digest('hex');
const round2 = (n) => Math.round(n * 100) / 100;

/* Gummibandet: samma formel som public/js/luck.js. Har spelaren lite kvar
   blir turen högre, har spelaren vunnit mycket blir den lägre. */
const LUCK_MIN = 0.7;
const LUCK_MAX = 1.35;

function luckFactor(balance, startBalance) {
  const start = Number(startBalance);
  const bal = Math.max(0, Number(balance) || 0);
  if (!(start > 0)) return 1;
  const ratio = bal / start;
  let factor = 1;
  if (ratio < 1) factor = 1 + Math.min(0.35, (1 - ratio) * 0.35);
  else if (ratio > 1.5) factor = 1 - Math.min(0.3, (ratio - 1.5) * 0.2);
  return Math.round(Math.min(LUCK_MAX, Math.max(LUCK_MIN, factor)) * 100) / 100;
}

function playerLuck(player, settings) {
  const conf = settings || {};
  if (conf.rubberBand === false) return 1;
  return luckFactor(player && player.balance, conf.startBalance);
}

function luckPayout(stake, mult, factor) {
  const sats = Math.max(0, Number(stake) || 0);
  const m = Math.max(1, Number(mult) || 1);
  const f = Math.min(LUCK_MAX, Math.max(LUCK_MIN, Number(factor) || 1));
  const raw = sats + sats * (m - 1) * f;
  return Math.max(round2(raw), round2(sats * 1.01));
}

function cleanName(name) {
  return String(name || '')
    .replace(/[\u0000-\u001f<>]/g, '')
    .trim()
    .slice(0, 24);
}

function cleanGame(game) {
  return String(game || 'okänt').replace(/[^a-z0-9_-]/gi, '').slice(0, 24) || 'okant';
}

/* Hur mycket som sparas. Databasen är en enda stor klump som laddas vid varje
   anrop, så allt som växer i det oändliga gör appen långsammare för alla. */
const KEEP = {
  playerLog: 60,
  studyLog: 120,
  transactions: 300,
  settledBets: 200,
  gifts: 20,
  pokemonMarket: 300,
  rigLog: 60,
  payoutKeys: 4000,
  payoutRuns: 50
};

/* ------------------------------ Pokémon-kort ------------------------------
   Ett pack kostar POKEMON_PACK_PRICE och ger ett slumpat kort. Korten kan
   säljas tillbaka till banken för ett fast värde per ovanlighet, eller läggas
   ut på marknaden där andra spelare köper dem till sitt eget pris. */
const POKEMON_PACK_PRICE = 500;
const POKEMON_CARD_LIMIT = 200;
const POKEMON_VALUES = { common: 10, rare: 10000, legendary: 50000 };
const POKEMON_ODDS = { common: 0.955, rare: 0.04, legendary: 0.005 };

/* Alla kort som kan komma ur ett pack. Inga bilder – bara emoji och namn. */
const POKEMON_DEX = [
  { name: 'Caterpie', emoji: '🐛', rarity: 'common' },
  { name: 'Weedle', emoji: '🐝', rarity: 'common' },
  { name: 'Pidgey', emoji: '🐦', rarity: 'common' },
  { name: 'Rattata', emoji: '🐭', rarity: 'common' },
  { name: 'Zubat', emoji: '🦇', rarity: 'common' },
  { name: 'Oddish', emoji: '🌱', rarity: 'common' },
  { name: 'Diglett', emoji: '🕳️', rarity: 'common' },
  { name: 'Meowth', emoji: '🐱', rarity: 'common' },
  { name: 'Psyduck', emoji: '🦆', rarity: 'common' },
  { name: 'Machop', emoji: '💪', rarity: 'common' },
  { name: 'Geodude', emoji: '🪨', rarity: 'common' },
  { name: 'Slowpoke', emoji: '🦥', rarity: 'common' },
  { name: 'Magnemite', emoji: '🧲', rarity: 'common' },
  { name: 'Gastly', emoji: '👻', rarity: 'common' },
  { name: 'Magikarp', emoji: '🐟', rarity: 'common' },
  { name: 'Sandshrew', emoji: '🦔', rarity: 'common' },
  { name: 'Vulpix', emoji: '🦊', rarity: 'common' },
  { name: 'Poliwag', emoji: '🐸', rarity: 'common' },
  { name: 'Abra', emoji: '🧘', rarity: 'common' },
  { name: 'Bellsprout', emoji: '🌿', rarity: 'common' },
  { name: 'Tentacool', emoji: '🪸', rarity: 'common' },
  { name: 'Ponyta', emoji: '🐴', rarity: 'common' },
  { name: 'Shellder', emoji: '🐚', rarity: 'common' },
  { name: 'Krabby', emoji: '🦀', rarity: 'common' },

  { name: 'Pikachu', emoji: '⚡', rarity: 'rare' },
  { name: 'Charmander', emoji: '🔥', rarity: 'rare' },
  { name: 'Squirtle', emoji: '💧', rarity: 'rare' },
  { name: 'Bulbasaur', emoji: '🍃', rarity: 'rare' },
  { name: 'Growlithe', emoji: '🐕', rarity: 'rare' },
  { name: 'Haunter', emoji: '😈', rarity: 'rare' },
  { name: 'Onix', emoji: '🐍', rarity: 'rare' },
  { name: 'Scyther', emoji: '🦗', rarity: 'rare' },
  { name: 'Lapras', emoji: '🐢', rarity: 'rare' },
  { name: 'Snorlax', emoji: '😴', rarity: 'rare' },
  { name: 'Gyarados', emoji: '🐉', rarity: 'rare' },
  { name: 'Arcanine', emoji: '🐺', rarity: 'rare' },
  { name: 'Gengar', emoji: '😱', rarity: 'rare' },
  { name: 'Alakazam', emoji: '🧠', rarity: 'rare' },
  { name: 'Machamp', emoji: '🤼', rarity: 'rare' },
  { name: 'Dragonair', emoji: '🐲', rarity: 'rare' },

  { name: 'Articuno', emoji: '❄️', rarity: 'legendary' },
  { name: 'Zapdos', emoji: '🌩️', rarity: 'legendary' },
  { name: 'Moltres', emoji: '🦅', rarity: 'legendary' },
  { name: 'Mewtwo', emoji: '🧬', rarity: 'legendary' },
  { name: 'Mew', emoji: '✨', rarity: 'legendary' },
  { name: 'Dragonite', emoji: '🐲', rarity: 'legendary' },
  { name: 'Lugia', emoji: '🌊', rarity: 'legendary' },
  { name: 'Ho-Oh', emoji: '🌈', rarity: 'legendary' }
];

/* Gästkonton (utan PIN) som inte varit inne på tre dygn städas bort. De kan
   ändå inte spela – de behövs bara för sittplatser, och de kontrolleras
   nedan. */
const STALE_GUEST_MS = Number(process.env.GUEST_TTL_DAYS || 3) * 24 * 60 * 60 * 1000;

/* Ett gästkonto skapas varje gång någon öppnar appen. För att antalet aldrig
   ska skena (robotar, gamla flikar) finns ett tak: fler än så här många
   gäster sparas inte, utan de som varit borta längst får vika. Konton med
   namn och PIN rörs aldrig. */
const MAX_GUESTS = Number(process.env.MAX_GUESTS || 250);

function seatedIds(db) {
  const ids = new Set();
  ['revolverTables', 'finnsTables', 'inposterTables'].forEach((key) => {
    const tables = db[key] || {};
    Object.values(tables).forEach((table) => {
      (table.seats || []).forEach((seat) => {
        if (seat && seat.playerId) ids.add(seat.playerId);
      });
      (table.players || []).forEach((p) => {
        if (p && p.id) ids.add(p.id);
      });
    });
  });
  return ids;
}

/* Krymper databasen till en lagom storlek. Körs både när den läses och när
   den sparas, så att inget kan växa ifrån oss. */
function pruneDb(db) {
  const players = db.players || {};
  const seats = seatedIds(db);
  const gone = new Set();
  const now = Date.now();

  Object.values(players).forEach((player) => {
    if (!player || !player.id) return;
    if (!player.pinHash && !seats.has(player.id)) {
      const seen = Number(player.lastSeen) || Number(player.createdAt) || 0;
      if (seen && now - seen > STALE_GUEST_MS) gone.add(player.id);
    }
  });

  /* Tak på antalet gäster: de som varit borta längst får vika. */
  const guests = Object.values(players).filter(
    (player) => player && player.id && !player.pinHash && !seats.has(player.id) && !gone.has(player.id)
  );
  if (guests.length > MAX_GUESTS) {
    guests
      .sort((a, b) => (Number(a.lastSeen) || 0) - (Number(b.lastSeen) || 0))
      .slice(0, guests.length - MAX_GUESTS)
      .forEach((player) => gone.add(player.id));
  }

  if (gone.size) {
    Object.keys(players).forEach((key) => {
      if (gone.has(players[key]?.id)) delete players[key];
    });
    console.log(`Städade bort ${gone.size} gästkonton`);
  }

  Object.values(players).forEach((player) => {
    if (Array.isArray(player.log) && player.log.length > KEEP.playerLog) {
      player.log = player.log.slice(0, KEEP.playerLog);
    }
    if (Array.isArray(player.studyLog) && player.studyLog.length > KEEP.studyLog) {
      player.studyLog = player.studyLog.slice(0, KEEP.studyLog);
    }
  });

  const keepNewest = (list, max) => (Array.isArray(list) && list.length > max ? list.slice(0, max) : list);

  db.transactions = keepNewest(
    (db.transactions || []).filter((tx) => !gone.has(tx?.playerId)),
    KEEP.transactions
  );
  db.gifts = keepNewest(db.gifts, KEEP.gifts);
  // Kort som ligger ute på marknaden av spelare som städats bort tas med.
  db.pokemonMarket = keepNewest(
    (db.pokemonMarket || []).filter((listing) => !gone.has(listing?.sellerId)),
    KEEP.pokemonMarket
  );
  db.rouletteRigLog = keepNewest(db.rouletteRigLog, KEEP.rigLog);

  /* Kvitton och fuskförsök för spelare som städats bort behövs inte längre. */
  if (db.antiCheat) {
    const tickets = db.antiCheat.tickets || {};
    Object.keys(tickets).forEach((id) => {
      if (gone.has(id)) delete tickets[id];
    });
    db.antiCheat.flags = keepNewest(
      (db.antiCheat.flags || []).filter((flag) => !gone.has(flag?.playerId)),
      ANTI_FLAGS_MAX
    );
  }

  if (Array.isArray(db.sportBets)) {
    // Öppna vad får aldrig försvinna – bara gamla avgjorda spel tas bort.
    const open = db.sportBets.filter((bet) => bet && bet.status === 'open');
    const settled = keepNewest(
      db.sportBets.filter((bet) => !bet || bet.status !== 'open').filter((bet) => !gone.has(bet?.playerId)),
      KEEP.settledBets
    );
    db.sportBets = open.concat(settled);
  }

  if (db.payouts) {
    db.payouts.keys = Array.isArray(db.payouts.keys) ? db.payouts.keys.slice(-KEEP.payoutKeys) : [];
    db.payouts.runs = keepNewest(db.payouts.runs, KEEP.payoutRuns);
  }

  return db;
}

/* Förut fanns ett tak på 100 000 kr i insats. Nu får man satsa hela saldot
   upp till en biljard, så en gammal sparad gräns höjs en gång. Markeringen
   gör att en lärare som sedan sänker gränsen i panelen behåller sitt val. */
function raiseStakeCeiling(db) {
  const settings = db.settings || {};
  if (settings.stakeCeiling === 'biljard') return false;
  settings.maxBet = Math.max(Number(settings.maxBet) || 0, MAX_STAKE);
  settings.sportMaxStake = Math.max(Number(settings.sportMaxStake) || 0, MAX_STAKE);
  settings.stakeCeiling = 'biljard';
  return true;
}

function normalizeDb(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {
    players: src.players && typeof src.players === 'object' ? src.players : {},
    transactions: Array.isArray(src.transactions) ? src.transactions : [],
    adminSessions: src.adminSessions && typeof src.adminSessions === 'object' ? src.adminSessions : {},
    settings: { ...DEFAULT_SETTINGS, ...(src.settings || {}) },
    sportBets: Array.isArray(src.sportBets) ? src.sportBets : [],
    payouts:
      src.payouts && typeof src.payouts === 'object'
        ? {
            keys: Array.isArray(src.payouts.keys) ? src.payouts.keys : [],
            runs: Array.isArray(src.payouts.runs) ? src.payouts.runs : []
          }
        : { keys: [], runs: [] },
    broadcast: typeof src.broadcast === 'string' ? src.broadcast : '',
    gifts: Array.isArray(src.gifts) ? src.gifts : [],
    pokemonMarket: Array.isArray(src.pokemonMarket) ? src.pokemonMarket : [],
    rouletteRig:
      src.rouletteRig && typeof src.rouletteRig === 'object' ? src.rouletteRig : {},
    rouletteRigLog: Array.isArray(src.rouletteRigLog) ? src.rouletteRigLog : [],
    revolverTables:
      src.revolverTables && typeof src.revolverTables === 'object' ? src.revolverTables : {},
    finnsTables:
      src.finnsTables && typeof src.finnsTables === 'object' ? src.finnsTables : {},
    inposterTables:
      src.inposterTables && typeof src.inposterTables === 'object' ? src.inposterTables : {},
    rouletteTables:
      src.rouletteTables && typeof src.rouletteTables === 'object' ? src.rouletteTables : {},
    /* Anti-fusket: öppna kvitton och loggade försök. */
    antiCheat:
      src.antiCheat && typeof src.antiCheat === 'object'
        ? {
            tickets: src.antiCheat.tickets && typeof src.antiCheat.tickets === 'object' ? src.antiCheat.tickets : {},
            flags: Array.isArray(src.antiCheat.flags) ? src.antiCheat.flags : [],
            since: Number(src.antiCheat.since) || Date.now()
          }
        : { tickets: {}, flags: [], since: Date.now() },
    createdAt: src.createdAt || Date.now()
  };

  /* Versionen följer med som en osynlig egenskap så att skrivningen kan
     kontrolleras mot precis den version den här förfrågan läste in. */
  if (src.__version != null) {
    try {
      Object.defineProperty(out, '__version', { value: src.__version, enumerable: false });
    } catch (e) {
      /* gick inte – då används senast lästa version */
    }
  }

  return pruneDb(out);
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req) {
  // Kroppen kan behöva läsas igen om förfrågan körs om efter en skrivkonflikt.
  if (req.__parsedBody !== undefined) return Promise.resolve(req.__parsedBody);
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    req.__parsedBody = req.body;
    return Promise.resolve(req.body);
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1e6) {
        reject(new Error('För stor förfrågan'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) {
        req.__parsedBody = {};
        return resolve(req.__parsedBody);
      }
      try {
        req.__parsedBody = JSON.parse(raw);
        resolve(req.__parsedBody);
      } catch (err) {
        reject(new Error('Ogiltig JSON'));
      }
    });
    req.on('error', reject);
  });
}

/** Buffrar svaret så att databasen hinner sparas innan klienten får svar.
    Utan detta kan t.ex. en admin-inloggning se ut att lyckas medan sessionen
    ännu inte ligger i databasen – nästa anrop får då 401. */
function createBuffer() {
  const state = { status: 200, headers: {}, chunks: [] };
  const res = {
    headersSent: false,
    setHeader(name, value) {
      state.headers[String(name).toLowerCase()] = value;
    },
    writeHead(code, headers) {
      state.status = code;
      if (headers) {
        Object.keys(headers).forEach((k) => {
          state.headers[String(k).toLowerCase()] = headers[k];
        });
      }
      return res;
    },
    write(chunk) {
      if (chunk) state.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      return true;
    },
    end(chunk) {
      if (chunk) res.write(chunk);
      res.headersSent = true;
      return res;
    },
    flush(target) {
      target.writeHead(state.status, state.headers);
      target.end(state.chunks.length ? Buffer.concat(state.chunks) : undefined);
    }
  };
  return res;
}

function createApi({ loadDb, saveDb, adminCode = 'Vincent12' }) {
  const ADMIN_CODE = String(adminCode || 'Vincent12').trim();

  /* Admin-token signeras med koden själv i stället för att sparas i databasen.
     Då fungerar inloggningen även om skrivningen till lagret dröjer. */
  const ADMIN_TTL = 8 * 60 * 60 * 1000;
  const adminSecret = ADMIN_CODE + '::admin-token-v1';
  const signAdmin = (payload) =>
    crypto.createHmac('sha256', adminSecret).update(String(payload)).digest('hex').slice(0, 40);

  function issueAdminToken() {
    const expires = now() + ADMIN_TTL;
    const nonce = uid(6);
    return `${expires}.${nonce}.${signAdmin(expires + '.' + nonce)}`;
  }

  function verifyAdminToken(raw) {
    const parts = String(raw || '').split('.');
    if (parts.length !== 3) return null;
    const expires = Number(parts[0]);
    if (!Number.isFinite(expires) || expires < now()) return null;
    const want = signAdmin(expires + '.' + parts[1]);
    if (parts[2].length !== want.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(parts[2]), Buffer.from(want))) return null;
    return { created: expires - ADMIN_TTL, expires };
  }

  let db = normalizeDb({});
  let dirty = false;

  /* /api/settings pollas av varje spelare med några sekunders mellanrum, och
     /api/health används som livstecken. För dem behöver vi inte ladda hela
     databasen varje gång – en liten kopia i minnet räcker. Den förnyas vid
     varje inläsning och sparning, så en adminändring syns direkt. */
  const SNAPSHOT_MS = 10 * 1000;
  let snapshot = null; // { at, settings, version, players }

  function rememberSnapshot() {
    try {
      snapshot = {
        at: Date.now(),
        settings: publicSettings(),
        version: settingsVersion(),
        players: Object.keys(db.players).length
      };
    } catch (err) {
      snapshot = null;
    }
  }

  function snapshotFresh() {
    return !!snapshot && Date.now() - snapshot.at < SNAPSHOT_MS;
  }

  /* ------------------------------ skärmtid ------------------------------ */

  const DAY_MS = 24 * 60 * 60 * 1000;
  const SCREEN_MAX_SEND = 600; // sekunder per rapportering (klienten skickar varje minut)
  const SCREEN_SESSION_GAP = 30 * 60 * 1000; // ny spelomgång efter 30 min utan aktivitet
  const SCREEN_KEEP_DAYS = 30;

  /** Datum i svensk tid, t.ex. 2026-11-03. */
  function dayKey(ts = Date.now()) {
    try {
      return new Date(ts).toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' });
    } catch (e) {
      return new Date(ts).toISOString().slice(0, 10);
    }
  }

  /** Lägger till skärmtid på en spelare och håller koll på dagar och omgångar. */
  function addScreenTime(player, seconds) {
    const secs = Math.min(SCREEN_MAX_SEND, Math.max(0, Math.round(Number(seconds) || 0)));
    if (!secs) return 0;

    player.screenTime = Math.round((player.screenTime || 0) + secs);
    player.screenDays = player.screenDays && typeof player.screenDays === 'object' ? player.screenDays : {};
    const key = dayKey();
    player.screenDays[key] = Math.round((player.screenDays[key] || 0) + secs);

    const days = Object.keys(player.screenDays).sort();
    while (days.length > SCREEN_KEEP_DAYS) delete player.screenDays[days.shift()];

    if (!player.screenLast || now() - player.screenLast > SCREEN_SESSION_GAP) {
      player.screenVisits = (player.screenVisits || 0) + 1;
    }
    player.screenLast = now();
    return secs;
  }

  /** Skärmtid för en dag, de senaste sju dagarna och i dag. */
  function screenStats(player) {
    const days = player.screenDays || {};
    const today = days[dayKey()] || 0;
    let week = 0;
    for (let i = 0; i < 7; i += 1) week += days[dayKey(Date.now() - i * DAY_MS)] || 0;
    return {
      screenTime: Math.round(player.screenTime || 0),
      screenToday: Math.round(today),
      screen7d: Math.round(week),
      screenVisits: player.screenVisits || 0,
      screenLast: player.screenLast || 0,
      screenDays: days
    };
  }

  const markDirty = () => {
    dirty = true;
  };

  /* ---- Paus: spelaren får plugga men inte spela ---- */

  /** Kvarvarande paustid i ms. 0 = inte pausad, -1 = pausad tills vidare. */
  function pauseLeft(player) {
    if (!player || !player.paused) return 0;
    if (!player.pausedUntil) return -1;
    const left = Number(player.pausedUntil) - now();
    return left > 0 ? left : 0;
  }

  function isPaused(player) {
    return pauseLeft(player) !== 0;
  }

  /** Tydligt svar till en pausad spelare – tiden räknas ned i klienten. */
  function pausedBody(player) {
    const left = pauseLeft(player);
    const minutes = left === -1 ? 0 : Math.ceil(left / 60000);
    return {
      error:
        left === -1
          ? 'Du är pausad – spelandet är avstängt tills personalen släpper på. Plugget funkar som vanligt.'
          : 'Du är pausad i ' + (minutes <= 1 ? 'mindre än en minut' : minutes + ' min') +
            ' – plugget funkar som vanligt.',
      paused: true,
      pausedUntil: left === -1 ? 0 : Number(player.pausedUntil) || 0,
      minutesLeft: minutes
    };
  }

  function publicPlayer(p) {
    const paused = isPaused(p);
    return {
      id: p.id,
      name: p.name,
      balance: p.balance,
      createdAt: p.createdAt,
      lastSeen: p.lastSeen,
      wagered: p.wagered || 0,
      won: p.won || 0,
      rounds: p.rounds || 0,
      quizCorrect: p.quizCorrect || 0,
      hasPin: !!p.pinHash,
      isGuest: !p.pinHash,
      admin: !!p.admin,
      banned: !!p.banned,
      paused,
      pausedUntil: paused ? Number(p.pausedUntil) || 0 : 0,
      pausedForever: paused && !p.pausedUntil,
      lastBonus: p.lastBonus || 0,
      biggestWin: p.biggestWin || 0,
      net: round2((p.won || 0) - (p.wagered || 0)),
      gameStats: p.gameStats || {},
      look: ateljeLook(p),
      owned: ateljeOwned(p),
      ...screenStats(p)
    };
  }

  /* Statistik per spel så att admin kan följa vad folk vinner. */
  function bumpGame(player, game, kind, amount) {
    if (!game || game === 'bonus' || game === 'admin' || game === 'konto') return;
    player.gameStats = player.gameStats || {};
    const stat = (player.gameStats[game] = player.gameStats[game] || { wagered: 0, won: 0, rounds: 0, best: 0 });
    if (kind === 'bet') {
      stat.wagered = round2(stat.wagered + amount);
      stat.rounds = (stat.rounds || 0) + 1;
    } else {
      stat.won = round2(stat.won + amount);
      if (amount > (stat.best || 0)) stat.best = round2(amount);
      if (amount > (player.biggestWin || 0)) player.biggestWin = round2(amount);
    }
  }

  /** Kort fingeravtryck av inställningarna – ändras varje gång admin sparar. */
  function settingsVersion() {
    return crypto.createHash('sha1').update(JSON.stringify(publicSettings())).digest('hex').slice(0, 12);
  }

  function publicSettings() {
    const out = { ...db.settings, banner: db.broadcast || db.settings.banner || '' };
    SECRET_SETTINGS.forEach((key) => delete out[key]);
    delete out.stakeCeiling; // intern markering, inte en inställning
    out.sportApiKeySet = !!db.settings.sportsApiKey;
    return out;
  }

  function logTransaction(player, kind, game, amount, balance) {
    const entry = { t: now(), kind, game, amount: round2(amount), balance: round2(balance) };
    player.log = player.log || [];
    player.log.unshift(entry);
    player.log = player.log.slice(0, 60);
    db.transactions.unshift({ ...entry, playerId: player.id, playerName: player.name });
    db.transactions = db.transactions.slice(0, KEEP.transactions);
  }

  /* Hittar vinster som låg exakt på det gamla taket – de klipptes av servern
     innan taket togs bort. Nyckeln gör att en vinst bara kan betalas ut en gång. */
  function legacyClippedWins() {
    const found = new Map();
    const paid = new Set(db.payouts.keys);
    const consider = (playerId, entry) => {
      if (!playerId || !db.players[playerId]) return;
      if (!entry || String(entry.kind) !== 'vinst') return;
      if (String(entry.game) === 'quiz') return;
      if (Math.abs(Number(entry.amount) - LEGACY_WIN_CAP) > 0.01) return;
      // Efter att taket togs bort kan en vinst på exakt 250 000 vara en ärlig vinst.
      if (!(Number(entry.t) > 0) || Number(entry.t) >= LEGACY_CAP_REMOVED_AT) return;
      const key = playerId + ':' + entry.t;
      if (paid.has(key)) return;
      const list = found.get(playerId) || [];
      if (list.some((x) => x.key === key)) return;
      list.push({ key, t: entry.t, game: String(entry.game || 'spel'), amount: Number(entry.amount) });
      found.set(playerId, list);
    };
    db.transactions.forEach((tx) => consider(tx.playerId, tx));
    Object.values(db.players).forEach((player) =>
      (player.log || []).forEach((entry) => consider(player.id, entry))
    );
    return found;
  }

  /* Vad varje spelare har till godo för klippta vinster. */
  function compensationPreview(perWin, onlyPlayerId) {
    const amountPerWin = Math.max(0, Math.round(Number(perWin) || LEGACY_WIN_CAP));
    const found = legacyClippedWins();
    const players = [];
    let total = 0;
    let winCount = 0;
    found.forEach((wins, playerId) => {
      if (onlyPlayerId && playerId !== onlyPlayerId) return;
      const player = db.players[playerId];
      if (!player) return;
      const owed = round2(wins.length * amountPerWin);
      total = round2(total + owed);
      winCount += wins.length;
      players.push({
        id: playerId,
        name: player.name,
        balance: player.balance,
        after: round2(player.balance + owed),
        wins,
        winCount: wins.length,
        owed
      });
    });
    players.sort((a, b) => b.owed - a.owed);
    return { legacyCap: LEGACY_WIN_CAP, perWin: amountPerWin, players, playerCount: players.length, winCount, total };
  }

  function newPlayer(name) {
    const id = uid(8);
    const salt = uid(8);
    const player = {
      id,
      name: cleanName(name) || 'Gäst ' + Math.floor(1000 + Math.random() * 9000),
      salt,
      pinHash: '',
      token: uid(16),
      balance: Number(db.settings.startBalance) || DEFAULT_SETTINGS.startBalance,
      createdAt: now(),
      lastSeen: now(),
      wagered: 0,
      won: 0,
      rounds: 0,
      quizCorrect: 0,
      banned: false,
      lastBonus: 0,
      biggestWin: 0,
      gameStats: {},
      screenTime: 0,
      screenDays: {},
      screenVisits: 0,
      screenLast: 0,
      log: []
    };
    db.players[id] = player;
    logTransaction(player, 'konto', 'nytt konto', 0, player.balance);
    markDirty();
    return player;
  }

  function findPlayerByToken(req) {
    const token = String(req.headers['x-token'] || '');
    if (!token) return null;
    const player = Object.values(db.players).find((p) => p.token === token);
    if (!player) return null;
    /* lastSeen rörs inte här. Hela databasen sparas som en klump, så en
       skrivning per anrop skulle få spelarna att krocka med varandra.
       /api/me sparar i stället tiden då och då (SEEN_SAVE_MS). */
    return player;
  }

  /* Hur ofta senast-sedd sparas. Oftare behövs inte – gränsen för "online"
     i adminpanelen är två minuter. */
  const SEEN_SAVE_MS = 45 * 1000;

  /* Alla måste ha ett eget konto (namn + PIN) innan de kan spela, ta bonus
     eller få quizmynt. Gästkontot som skapas vid första besöket får bara
     läsa och byta namn – det räcker inte för att spela. */
  const ACCOUNT_REQUIRED = 'Skapa ett konto först – alla måste ha ett eget konto i Plugghörnan';

  function accountBlocked(player) {
    return !player || !player.pinHash;
  }

  /* Panelen öppnas antingen med personal-koden (x-admin-token) eller med ett
     konto som fått admin helt och hållet. Då räcker spelarens egen session –
     ingen kod behövs, och rättigheten följer med kontot på alla enheter. */
  function adminFromRequest(req) {
    const token = String(req.headers['x-admin-token'] || '');
    if (token) {
      const signed = verifyAdminToken(token);
      if (signed) return signed;
      const session = db.adminSessions[token];
      if (!session) return null;
      if (session.expires < now()) {
        delete db.adminSessions[token];
        markDirty();
        return null;
      }
      return session;
    }
    const player = findPlayerByToken(req);
    if (player && player.admin && !player.banned) {
      return { created: Number(player.adminSince) || 0, expires: 0, playerId: player.id, name: player.name };
    }
    return null;
  }

  /* ------------------------------ roulettens kontrollpanel ------------------------------ */

  function rouletteRigMap() {
    if (!db.rouletteRig || typeof db.rouletteRig !== 'object') db.rouletteRig = {};
    return db.rouletteRig;
  }

  function rouletteRigLog() {
    if (!Array.isArray(db.rouletteRigLog)) db.rouletteRigLog = [];
    return db.rouletteRigLog;
  }

  /* Panelen kräver den hemliga roulettekoden och en spelare med eget konto –
     en gäst som inte skapat konto kommer inte åt den. Admin går före. */
  function rouletteController(req, body) {
    if (adminFromRequest(req)) return { by: 'admin' };
    const player = findPlayerByToken(req);
    if (accountBlocked(player)) return null;
    const code = String((req.headers && req.headers['x-roulette-code']) || (body && body.code) || '').trim();
    if (code && code === ROULETTE_CODE) return { by: 'kod' };
    return null;
  }

  /* En tvingad förlust som legat kvar för länge gäller inte längre. */
  function activeRig(playerId) {
    const rig = rouletteRigMap()[playerId];
    if (!rig) return null;
    if (!(rig.at > 0) || now() - rig.at > RIG_TTL_MS) {
      delete rouletteRigMap()[playerId];
      markDirty();
      return null;
    }
    return rig;
  }

  /* ------------------------------ anti-fusk ------------------------------ */

  /* Kvittona ligger i databasen, så en omladdning mitt i en giv inte klipper
     en ärlig vinst: klienten skickar sitt kvitto, men servern hittar också det
     senaste kvittot för spelaren om ett skulle tappas. Ett kvitto har en
     budget (insats × spelets maxmultiplikator) som vinsterna dras från, så
     flera utbetalningar efter samma insats (t.ex. splitt i blackjack) ryms –
     men aldrig mer än reglerna kan ge. */
  function antiState() {
    if (!db.antiCheat || typeof db.antiCheat !== 'object') db.antiCheat = {};
    if (!db.antiCheat.tickets || typeof db.antiCheat.tickets !== 'object') db.antiCheat.tickets = {};
    if (!Array.isArray(db.antiCheat.flags)) db.antiCheat.flags = [];
    if (!(Number(db.antiCheat.since) > 0)) db.antiCheat.since = now();
    return db.antiCheat;
  }

  /** Högsta vinst som spelreglerna kan ge för en insats. */
  function antiMaxWin(game, stake) {
    const mult = ANTI_MAX_MULT[game] || ANTI_MAX_MULT.other;
    return Math.min(CREDIT_MAX, Math.round(Math.max(0, Number(stake) || 0) * mult));
  }

  /** Nytt kvitto efter en insats. */
  function antiIssueTicket(player, game, amount) {
    const state = antiState();
    const mine = Array.isArray(state.tickets[player.id]) ? state.tickets[player.id] : [];
    const ticket = {
      id: uid(12),
      game,
      amount: round2(amount),
      budget: antiMaxWin(game, amount),
      at: now()
    };
    mine.unshift(ticket);
    state.tickets[player.id] = mine.slice(0, ANTI_TICKETS_MAX);
    return ticket.id;
  }

  /** Hittar kvittot för en utbetalning: klientens eget, annars det senaste. */
  function antiFindTicket(player, wantedId, game) {
    const state = antiState();
    const mine = (state.tickets[player.id] || []).filter(
      (t) => t && Number(t.budget) > 0 && t.at > 0 && now() - t.at <= ANTI_TICKET_MS && t.game === game
    );
    /* Klienten skickar sitt kvitto. Skickas inget alls (t.ex. efter en
       omladdning) duger det senaste för samma spel – men ett kvitto som
       skickats och inte finns får aldrig ersättas av ett annat. */
    if (wantedId) return mine.find((t) => t.id === String(wantedId)) || null;
    return mine[0] || null;
  }

  /** Drar ett belopp ur kvittots budget; är budgeten slut försvinner kvittot. */
  function antiSpendTicket(player, ticket, amount) {
    ticket.budget = Math.max(0, round2(Number(ticket.budget) - amount));
    if (ticket.budget <= 0) {
      const mine = antiState().tickets[player.id] || [];
      antiState().tickets[player.id] = mine.filter((t) => t && t.id !== ticket.id);
    }
  }

  /** Loggar ett fuskförsök. Spelaren förlorar inget som redan är insatt. */
  function antiFlag(player, kind, detail = {}) {
    const state = antiState();
    const flag = {
      id: uid(6),
      at: now(),
      playerId: player.id,
      name: player.name,
      kind,
      game: cleanGame(detail.game),
      claimed: Math.round(Number(detail.claimed) || 0),
      allowed: Math.round(Number(detail.allowed) || 0),
      stake: Math.round(Number(detail.stake) || 0)
    };
    state.flags.unshift(flag);
    state.flags = state.flags.slice(0, ANTI_FLAGS_MAX);
    /* Fuskförsöket syns också i spelarens egen logg, så admin ser det i
       spelarlistan utan att öppna anti-fuskfliken. */
    logTransaction(player, 'fusk', flag.game, 0, player.balance);
    markDirty();
    return flag;
  }

  /** Sammanställning till adminpanelen: försök per spelare och senaste först. */
  function antiReport() {
    const state = antiState();
    const byPlayer = new Map();
    state.flags.forEach((flag) => {
      const row = byPlayer.get(flag.playerId) || {
        playerId: flag.playerId,
        name: flag.name,
        count: 0,
        claimed: 0,
        last: 0,
        kinds: {}
      };
      row.count += 1;
      row.claimed += Number(flag.claimed) || 0;
      row.last = Math.max(row.last, Number(flag.at) || 0);
      row.kinds[flag.kind] = (row.kinds[flag.kind] || 0) + 1;
      row.name = flag.name || row.name;
      byPlayer.set(flag.playerId, row);
    });
    const players = [...byPlayer.values()].sort((a, b) => b.last - a.last);
    const tickets = Object.values(state.tickets).reduce((sum, list) => sum + (Array.isArray(list) ? list.length : 0), 0);
    return {
      flags: state.flags,
      players,
      since: state.since,
      totals: {
        attempts: state.flags.length,
        players: players.length,
        claimed: players.reduce((sum, row) => sum + row.claimed, 0),
        openTickets: tickets
      }
    };
  }

  /* ------------------------------ fotboll ------------------------------ */

  /* Live-flödet kan tappa en match mellan listningen och spelet (matchen
     hinner bli klar eller källan byter sida). Vi minns nyligen sedda matcher
     en stund, så ett spel som lagts från listan alltid går att lägga. */
  const MATCH_MEMORY_MS = 10 * 60 * 1000;
  const matchMemory = new Map();

  function rememberMatches(feed) {
    (feed.matches || []).forEach((m) => {
      if (m && m.id) matchMemory.set(String(m.id), { match: m, at: now() });
    });
    if (matchMemory.size > 400) {
      const sorted = [...matchMemory.entries()].sort((a, b) => a[1].at - b[1].at);
      sorted.slice(0, sorted.length - 400).forEach(([id]) => matchMemory.delete(id));
    }
  }

  function rememberedMatch(id) {
    const hit = matchMemory.get(String(id));
    if (!hit) return null;
    if (now() - hit.at > MATCH_MEMORY_MS) {
      matchMemory.delete(String(id));
      return null;
    }
    return hit.match;
  }

  async function sportsFeed(sport) {
    const kind = sport === 'hockey' ? 'hockey' : 'football';
    const feed = await sports.getFeed({
      sport: kind,
      margin: Number(db.settings.sportMargin) || 0,
      apiKey: db.settings.sportsApiKey || '',
      source: kind === 'hockey' ? 'auto' : db.settings.sportsSource || 'auto'
    });
    try {
      rememberMatches(feed);
    } catch (err) {
      /* minnet är bara en extra trygghet */
    }
    return feed;
  }

  function betLimit() {
    const max = Math.max(10, Math.min(Number(db.settings.sportMaxStake) || MAX_STAKE, MAX_STAKE));
    const min = Math.max(1, Math.min(Number(db.settings.minBet) || 10, max));
    return { min, max };
  }

  function publicBet(bet) {
    const match = bet.matchLabel || '';
    return {
      id: bet.id,
      matchId: bet.matchId,
      sport: bet.sport || 'football',
      playerId: bet.playerId,
      playerName: bet.playerName || (db.players[bet.playerId] ? db.players[bet.playerId].name : ''),
      match: match,
      league: bet.league || '',
      market: bet.market,
      marketLabel: bet.marketLabel || sports.marketLabel(bet.market, bet.selection),
      selection: bet.selection,
      selectionLabel: bet.selectionLabel || bet.selection,
      stake: bet.stake,
      odds: bet.odds,
      luck: Number(bet.luck) || 1,
      potential: luckPayout(bet.stake, bet.odds, bet.luck),
      status: bet.status,
      placedAt: bet.placedAt,
      settledAt: bet.settledAt || null,
      payout: bet.payout || 0,
      result: bet.result || null
    };
  }

  /** Avgör öppna sportspel när matcherna är färdigspelade. */
  async function settleSports() {
    const open = (db.sportBets || []).filter((b) => b.status === 'open');
    if (!open.length) return { settled: 0, feeds: {} };
    const feeds = {};
    const kinds = [...new Set(open.map((b) => (b.sport === 'hockey' ? 'hockey' : 'football')))];
    await Promise.all(
      kinds.map(async (kind) => {
        try {
          feeds[kind] = await sportsFeed(kind);
        } catch (err) {
          feeds[kind] = null;
        }
      })
    );
    const indexes = {};
    kinds.forEach((kind) => {
      const feed = feeds[kind];
      indexes[kind] = feed ? new Map(feed.matches.map((m) => [m.id, m])) : null;
    });
    let settled = 0;
    open.forEach((bet) => {
      const kind = bet.sport === 'hockey' ? 'hockey' : 'football';
      const index = indexes[kind];
      if (!index) return;
      const player = db.players[bet.playerId];
      const match = index.get(bet.matchId);
      const decision = match ? sports.decideOutcome(match, bet) : null;
      if (match && match.status === 'finished' && decision) {
        bet.status = decision;
        bet.settledAt = now();
        bet.result = match.result ? match.result.home + '-' + match.result.away : null;
        if (decision === 'won' && player) {
          const payout = luckPayout(bet.stake, bet.odds, bet.luck);
          bet.payout = payout;
          player.balance = round2(player.balance + payout);
          player.won = round2((player.won || 0) + payout);
          bumpGame(player, 'sport', 'win', payout);
          logTransaction(player, 'vinst', 'sport', payout, player.balance);
        } else if (decision === 'void' && player) {
          player.balance = round2(player.balance + bet.stake);
          bet.payout = bet.stake;
          logTransaction(player, 'aterbetalning', 'sport', bet.stake, player.balance);
        }
        settled += 1;
      } else if (!match && now() - bet.placedAt > 4 * 60 * 60 * 1000) {
        // Matchen finns inte kvar längre – insatsen betalas tillbaka.
        bet.status = 'void';
        bet.settledAt = now();
        if (player) {
          player.balance = round2(player.balance + bet.stake);
          logTransaction(player, 'aterbetalning', 'sport', bet.stake, player.balance);
        }
        settled += 1;
      }
    });
    if (settled) markDirty();
    return { settled, feeds };
  }

  /* ------------------------------ rysk roulette mot varandra ------------------------------ */

  /* Ett bord där 2–6 spelare lägger samma insats i en gemensam kassa. Sedan
     turas de om att trycka av samma revolver: tom kammare = du lever och
     turen går vidare, kulan = du är ute. Den som står kvar ensam tar hela
     kassan. Huset tar ingenting – alla mynt som läggs i kassan betalas ut
     igen. Kulan dras alltid på servern, så ingen klient kan se var den ligger. */
  const RVB_GAME = 'revolverbord';
  const RVB = {
    CHAMBERS: 6,
    MAX_SEATS: 6,
    MIN_SEATS: 2,
    TURN_MS: 45 * 1000, // tid att trycka av innan bordet gör det åt dig
    LOBBY_MS: 10 * 60 * 1000, // tomt väntrum stängs och betalar tillbaka
    IDLE_MS: 15 * 60 * 1000, // stillastående match avbryts
    KEEP_MS: 20 * 60 * 1000, // färdiga bord ligger kvar en stund
    LOG_MAX: 14
  };

  function rvbTables() {
    if (!db.revolverTables || typeof db.revolverTables !== 'object') db.revolverTables = {};
    return db.revolverTables;
  }

  function rvbTable(id) {
    const key = String(id || '');
    if (!key) return null;
    const table = rvbTables()[key];
    return table && typeof table === 'object' ? table : null;
  }

  function rvbSeatOf(table, playerId) {
    return (table.seats || []).find((s) => s.playerId === playerId) || null;
  }

  function rvbAliveSeats(table) {
    return (table.seats || []).filter((s) => s.alive && !s.left);
  }

  function rvbNextAlive(table, from) {
    const seats = table.seats || [];
    for (let step = 1; step <= seats.length; step += 1) {
      const i = (from + step) % seats.length;
      if (seats[i].alive && !seats[i].left) return i;
    }
    return -1;
  }

  function rvbLog(table, kind, text) {
    if (!Array.isArray(table.log)) table.log = [];
    table.log.unshift({ t: now(), kind, text });
    table.log = table.log.slice(0, RVB.LOG_MAX);
  }

  /* En jämn kammare ur de sex – kulan läggs bara här på servern. */
  function rvbChamber() {
    return crypto.randomInt(0, RVB.CHAMBERS);
  }

  function rvbTouch(table) {
    table.updatedAt = now();
    markDirty();
  }

  /* Insatsen till kassan dras precis som ett vanligt spel: saldo, statistik
     och en rad i spelloggen. */
  function rvbTakeAnte(player, amount, table) {
    const ante = round2(amount);
    player.balance = round2(player.balance - ante);
    player.wagered = round2((player.wagered || 0) + ante);
    player.rounds = (player.rounds || 0) + 1;
    bumpGame(player, RVB_GAME, 'bet', ante);
    logTransaction(player, 'insats', RVB_GAME, -ante, player.balance);
    table.pot = round2((table.pot || 0) + ante);
    return ante;
  }

  function rvbPayWin(player, amount) {
    const win = Math.min(round2(amount), CREDIT_MAX);
    player.balance = round2(player.balance + win);
    player.won = round2((player.won || 0) + win);
    bumpGame(player, RVB_GAME, 'win', win);
    logTransaction(player, 'vinst', RVB_GAME, win, player.balance);
    return win;
  }

  function rvbRefund(player, amount) {
    const back = round2(Math.max(0, Number(amount) || 0));
    if (!back) return 0;
    player.balance = round2(player.balance + back);
    logTransaction(player, 'aterbetalning', RVB_GAME, back, player.balance);
    return back;
  }

  /* Sista spelaren kvar tar kassan – hela potten, utan avdrag. */
  function rvbFinish(table, winnerSeat) {
    table.phase = 'done';
    table.turn = -1;
    table.autoAt = 0;
    table.finishedAt = now();
    const prize = round2(table.pot || 0);
    table.prize = prize;
    table.pot = 0;
    table.winner = winnerSeat ? { playerId: winnerSeat.playerId, name: winnerSeat.name } : null;
    const winner = winnerSeat ? db.players[winnerSeat.playerId] : null;
    if (winnerSeat && winner && !winner.banned) {
      rvbPayWin(winner, prize);
      rvbLog(table, 'vinst', `🏆 ${winnerSeat.name} står kvar och tar hela kassan: ${Math.round(prize)} kr`);
    } else {
      rvbLog(table, 'slut', 'Ingen stod kvar – kassan betalades tillbaka.');
      (table.seats || []).forEach((seat) => {
        const p = db.players[seat.playerId];
        if (p) rvbRefund(p, table.ante);
      });
      table.prize = 0;
    }
    rvbTouch(table);
    return table.winner;
  }

  /* Ett klick på avtryckaren. Kammaren som ligger under hanen avgör. */
  function rvbPull(table, seatIndex) {
    const seat = (table.seats || [])[seatIndex];
    if (!seat || !seat.alive || seat.left) return { error: 'Du är inte med i matchen längre' };

    const chamber = Number(table.cyclePulls) || 0;
    const fires = chamber === Number(table.bullet);
    table.cyclePulls = chamber + 1;
    table.pulls = (table.pulls || 0) + 1;
    table.lastPull = { seat: seatIndex, playerId: seat.playerId, chamber: chamber + 1, fires, at: now() };

    if (fires) {
      seat.alive = false;
      seat.outAt = now();
      table.bangs = (table.bangs || 0) + 1;
      rvbLog(table, 'bang', `💥 PANG! ${seat.name} är ute – kammare ${chamber + 1} var laddad.`);
      /* Ny laddning: kulan ligger på ett nytt hemligt ställe och nästa
         levande spelare efter den som sköts börjar. */
      table.cyclePulls = 0;
      table.bullet = rvbChamber();
      table.cycle = (table.cycle || 0) + 1;
      const left = rvbAliveSeats(table);
      if (left.length <= 1) {
        rvbFinish(table, left[0] || null);
        return { fires: true, finished: true };
      }
      table.turn = rvbNextAlive(table, seatIndex);
    } else {
      rvbLog(table, 'klick', `Klick ${chamber + 1}: tom kammare – ${seat.name} lever.`);
      table.turn = rvbNextAlive(table, seatIndex);
    }

    table.autoAt = now() + RVB.TURN_MS;
    rvbTouch(table);
    return { fires };
  }

  /* Har spelaren inte tryckt av i tid gör bordet det åt hen. */
  function rvbAutoAdvance(table) {
    if (!table || table.phase !== 'playing') return;
    let guard = 0;
    while (table.phase === 'playing' && Number(table.autoAt) > 0 && now() > Number(table.autoAt) && guard < 4) {
      guard += 1;
      const seat = (table.seats || [])[table.turn];
      if (!seat || !seat.alive || seat.left) {
        table.turn = rvbNextAlive(table, Number(table.turn) || 0);
        if (table.turn < 0) {
          rvbFinish(table, null);
          return;
        }
        table.autoAt = now() + RVB.TURN_MS;
        rvbTouch(table);
        continue;
      }
      rvbLog(table, 'auto', `⏱ ${seat.name} lät tiden gå – bordet tryckte av åt hen.`);
      rvbPull(table, table.turn);
    }
  }

  /* Städning: tomma väntrum stängs, stillastående matcher avbryts och gamla
     bord försvinner. Alla som fortfarande sitter vid bordet får sin insats
     tillbaka när ett bord stängs utan vinnare. */
  function rvbSweep() {
    const tables = rvbTables();
    Object.keys(tables).forEach((id) => {
      const table = tables[id];
      if (!table || typeof table !== 'object') {
        delete tables[id];
        markDirty();
        return;
      }
      const touched = Number(table.updatedAt) || Number(table.finishedAt) || Number(table.createdAt) || 0;
      const age = now() - touched;

      if (table.phase === 'done') {
        if (now() - (Number(table.finishedAt) || 0) > RVB.KEEP_MS) {
          delete tables[id];
          markDirty();
        }
        return;
      }

      const refundSeats = () => {
        (table.seats || []).forEach((seat) => {
          if (seat.left) return;
          const p = db.players[seat.playerId];
          if (p) rvbRefund(p, table.ante);
        });
        table.pot = 0;
        table.prize = 0;
        table.winner = null;
        table.turn = -1;
        table.autoAt = 0;
        table.phase = 'done';
        table.finishedAt = now();
      };

      if (table.phase === 'lobby' && age > RVB.LOBBY_MS) {
        refundSeats();
        table.expired = true;
        rvbLog(table, 'slut', 'Bordet stängdes – alla fick tillbaka sin insats.');
        rvbTouch(table);
        return;
      }

      if (table.phase === 'playing' && age > RVB.IDLE_MS) {
        refundSeats();
        table.voided = true;
        rvbLog(table, 'slut', 'Matchen avbröts – alla fick tillbaka sin insats.');
        rvbTouch(table);
      }
    });
  }

  /** Bordsläget som klienterna ser det. Kulan avslöjas aldrig i förväg. */
  function rvbPublic(table, viewer) {
    const seats = (table.seats || []).map((seat, index) => ({
      index,
      playerId: seat.playerId,
      name: seat.name,
      alive: !!seat.alive && !seat.left,
      left: !!seat.left,
      isYou: !!viewer && viewer.id === seat.playerId,
      isHost: table.hostId === seat.playerId,
      isTurn: table.phase === 'playing' && Number(table.turn) === index
    }));
    const turnSeat = table.phase === 'playing' ? seats[Number(table.turn)] || null : null;
    const me = viewer ? seats.find((s) => s.playerId === viewer.id) || null : null;
    const autoAt = Number(table.autoAt) || 0;
    const lastPull = table.lastPull && typeof table.lastPull === 'object' ? table.lastPull : null;
    return {
      id: table.id,
      ante: round2(table.ante),
      pot: round2(table.pot || 0),
      prize: round2(table.prize || 0),
      phase: table.phase,
      hostId: table.hostId,
      hostName: table.hostName,
      seats,
      seated: seats.filter((s) => !s.left).length,
      maxSeats: RVB.MAX_SEATS,
      minSeats: RVB.MIN_SEATS,
      chambers: RVB.CHAMBERS,
      turn: table.phase === 'playing' ? Number(table.turn) : -1,
      turnName: turnSeat ? turnSeat.name : '',
      turnPlayerId: turnSeat ? turnSeat.playerId : null,
      chamberNo: Math.min(RVB.CHAMBERS, (Number(table.cyclePulls) || 0) + 1),
      pulls: Number(table.pulls) || 0,
      bangs: Number(table.bangs) || 0,
      cycle: Number(table.cycle) || 0,
      autoAt,
      secondsLeft: autoAt ? Math.max(0, Math.ceil((autoAt - now()) / 1000)) : 0,
      turnMs: RVB.TURN_MS,
      log: (table.log || []).slice(0, 8),
      lastPull,
      winner: table.winner || null,
      finishedAt: Number(table.finishedAt) || 0,
      voided: !!table.voided,
      expired: !!table.expired,
      isHost: !!viewer && viewer.id === table.hostId,
      you: me ? { seat: me.index, alive: me.alive, isTurn: !!turnSeat && turnSeat.playerId === me.playerId } : null,
      serverNow: now()
    };
  }

  /* Gemensamma kontroller för alla bordsanrop. */
  function rvbPlayerOrError(req, res) {
    const player = findPlayerByToken(req);
    if (!player) {
      json(res, 401, { error: 'Ingen giltig session' });
      return null;
    }
    if (player.banned) {
      json(res, 403, { error: 'Kontot är avstängt', banned: true });
      return null;
    }
    if (isPaused(player)) {
      json(res, 403, pausedBody(player));
      return null;
    }
    if (accountBlocked(player)) {
      json(res, 403, { error: ACCOUNT_REQUIRED, needAccount: true });
      return null;
    }
    return player;
  }

  function rvbActiveTableOf(player) {
    return (
      Object.values(rvbTables()).find(
        (t) => t && t.phase !== 'done' && t.seats && t.seats.some((s) => s.playerId === player.id && !s.left)
      ) || null
    );
  }

  function rvbLimits() {
    const min = Math.max(1, Math.min(Number(db.settings.minBet) || 10, MAX_STAKE));
    const max = Math.max(min, Math.min(Number(db.settings.maxBet) || MAX_STAKE, MAX_STAKE));
    return { min, max };
  }


  /* ------------------------------ Finns i sjön ------------------------------ */

  /* Ett klassiskt kortspel vid ett bord: 2–6 spelare lägger samma insats i en
     gemensam kassa. Man frågar en motspelare efter en valör man redan har
     själv – har hen korten får man dem och frågar igen, annars säger hen
     "Finns i sjön!" och man drar ett kort ur sjön. Den som har flest fyrtal
     när korten är slut tar kassan (lika delar vid lika). Händer och sjö ligger
     bara här på servern – klienten får se sin egen hand och hur många kort de
     andra har. */
  const FINNS_GAME = 'finns';
  const FINNS = {
    MIN_SEATS: 2,
    MAX_SEATS: 6,
    HAND_SMALL: 7, // 2–3 spelare
    HAND_BIG: 5, // 4–6 spelare
    RANKS: ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'],
    SUITS: 4,
    TURN_MS: 45 * 1000,
    LOBBY_MS: 10 * 60 * 1000,
    IDLE_MS: 15 * 60 * 1000,
    KEEP_MS: 20 * 60 * 1000,
    LOG_MAX: 18
  };
  const FINNS_RANK_SV = {
    A: 'ess',
    2: 'tvåor',
    3: 'treor',
    4: 'fyror',
    5: 'femmor',
    6: 'sexor',
    7: 'sjuor',
    8: 'åttor',
    9: 'nior',
    10: 'tior',
    J: 'knektar',
    Q: 'damer',
    K: 'kungar'
  };
  const FINNS_SUIT_SV = ['♠', '♥', '♦', '♣'];

  function finnsTables() {
    if (!db.finnsTables || typeof db.finnsTables !== 'object') db.finnsTables = {};
    return db.finnsTables;
  }

  function finnsTable(id) {
    const key = String(id || '');
    if (!key) return null;
    const table = finnsTables()[key];
    return table && typeof table === 'object' ? table : null;
  }

  function finnsSeatOf(table, playerId) {
    return (table.seats || []).find((s) => s.playerId === playerId && !s.left) || null;
  }

  function finnsSeatIndex(table, playerId) {
    return (table.seats || []).findIndex((s) => s.playerId === playerId && !s.left);
  }

  function finnsActiveSeats(table) {
    return (table.seats || []).filter((s) => !s.left && !s.out);
  }

  function finnsCards(seat) {
    return seat && Array.isArray(seat.hand) ? seat.hand : [];
  }

  function finnsBooks(seat) {
    return seat && Array.isArray(seat.books) ? seat.books : [];
  }

  function finnsRankCount(seat, rank) {
    return finnsCards(seat).filter((c) => c.r === rank).length;
  }

  function finnsLog(table, kind, text) {
    if (!Array.isArray(table.log)) table.log = [];
    table.log.unshift({ t: now(), kind, text });
    table.log = table.log.slice(0, FINNS.LOG_MAX);
  }

  function finnsTouch(table) {
    table.updatedAt = now();
    markDirty();
  }

  /* En blandad lek på 52 kort. Färgen följer med bara för att korten ska se
     ut som kort – det är valören som räknas i Finns i sjön. */
  function finnsDeck() {
    const cards = [];
    FINNS.RANKS.forEach((r) => {
      for (let s = 0; s < FINNS.SUITS; s += 1) cards.push({ r, s });
    });
    for (let i = cards.length - 1; i > 0; i -= 1) {
      const j = crypto.randomInt(0, i + 1);
      const tmp = cards[i];
      cards[i] = cards[j];
      cards[j] = tmp;
    }
    return cards;
  }

  /* Insatsen till kassan dras som ett vanligt spel: saldo, statistik och en
     rad i spelarens myntlogg. */
  function finnsTakeAnte(player, amount, table) {
    const ante = round2(amount);
    player.balance = round2(player.balance - ante);
    player.wagered = round2((player.wagered || 0) + ante);
    player.rounds = (player.rounds || 0) + 1;
    bumpGame(player, FINNS_GAME, 'bet', ante);
    logTransaction(player, 'insats', FINNS_GAME, -ante, player.balance);
    table.pot = round2((table.pot || 0) + ante);
    return ante;
  }

  function finnsPayWin(player, amount) {
    const win = Math.min(round2(amount), CREDIT_MAX);
    if (!(win > 0)) return 0;
    player.balance = round2(player.balance + win);
    player.won = round2((player.won || 0) + win);
    bumpGame(player, FINNS_GAME, 'win', win);
    logTransaction(player, 'vinst', FINNS_GAME, win, player.balance);
    return win;
  }

  function finnsRefund(player, amount) {
    const back = round2(Math.max(0, Number(amount) || 0));
    if (!back) return 0;
    player.balance = round2(player.balance + back);
    logTransaction(player, 'aterbetalning', FINNS_GAME, back, player.balance);
    return back;
  }

  /* Fyra lika på hand läggs ner direkt – det är de som räknas när korten är
     slut. */
  function finnsCollectBooks(table, seat) {
    const ranks = [...new Set(finnsCards(seat).map((c) => c.r))];
    let made = 0;
    ranks.forEach((rank) => {
      if (finnsRankCount(seat, rank) < 4) return;
      seat.hand = finnsCards(seat).filter((c) => c.r !== rank);
      if (!Array.isArray(seat.books)) seat.books = [];
      seat.books.push(rank);
      made += 1;
      finnsLog(table, 'bok', `📕 ${seat.name} la ner fyra ${FINNS_RANK_SV[rank] || rank} – ett fyrtal!`);
    });
    return made;
  }

  function finnsNextActive(table, from) {
    const seats = table.seats || [];
    for (let step = 1; step <= seats.length; step += 1) {
      const i = (Number(from) + step + seats.length) % seats.length;
      const seat = seats[i];
      if (seat && !seat.left && !seat.out) return i;
    }
    return -1;
  }

  function finnsAdvance(table, from) {
    const next = finnsNextActive(table, from);
    if (next < 0) {
      finnsFinish(table);
      return -1;
    }
    table.turn = next;
    table.autoAt = now() + FINNS.TURN_MS;
    return next;
  }

  /** Korten är slut när alla fyrtal är nere, eller när sjön och händerna är tomma. */
  function finnsShouldFinish(table) {
    const seats = (table.seats || []).filter((s) => !s.left);
    if (!seats.length) return true;
    const books = seats.reduce((sum, s) => sum + finnsBooks(s).length, 0);
    if (books >= FINNS.RANKS.length) return true;
    const seaEmpty = !(table.sea || []).length;
    if (!seaEmpty) return false;
    /* Sjön är tom: bara en spelare kan inte bygga fler fyrtal själv. */
    const holders = seats.filter((s) => !s.out && finnsCards(s).length);
    if (holders.length <= 1) return true;
    return seats.every((s) => !finnsCards(s).length);
  }

  /* Flest fyrtal vinner kassan. Lika många delar lika – huset tar ingenting. */
  function finnsFinish(table) {
    if (table.phase === 'done') return table.winner;
    table.phase = 'done';
    table.turn = -1;
    table.autoAt = 0;
    table.finishedAt = now();

    const seats = (table.seats || []).filter((s) => !s.left);
    const best = seats.reduce((max, s) => Math.max(max, finnsBooks(s).length), 0);
    const top = seats.filter((s) => finnsBooks(s).length === best && best > 0);
    const prize = round2(table.pot || 0);
    table.pot = 0;
    table.prize = 0;
    table.winners = [];
    table.winner = null;

    if (!top.length) {
      finnsLog(table, 'slut', 'Ingen fick ihop ett fyrtal – alla fick tillbaka sin insats.');
      seats.forEach((seat) => {
        const p = db.players[seat.playerId];
        if (p) finnsRefund(p, table.ante);
      });
      finnsTouch(table);
      return null;
    }

    const share = round2(prize / top.length);
    let paid = 0;
    top.forEach((seat) => {
      const p = db.players[seat.playerId];
      if (!p || p.banned) return;
      const amount = round2(Math.min(share, prize - paid));
      const got = finnsPayWin(p, amount);
      if (got > 0) {
        paid = round2(paid + got);
        seat.prize = got;
      }
    });
    table.prize = paid;
    table.winners = top.map((s) => ({ playerId: s.playerId, name: s.name, books: best, prize: round2(s.prize || 0) }));
    if (top.length === 1) {
      table.winner = table.winners[0];
      finnsLog(table, 'vinst', `🏆 ${top[0].name} vann med flest fyrtal (${best}) och tar ${Math.round(paid)} kr.`);
    } else {
      finnsLog(
        table,
        'vinst',
        `🤝 Lika många fyrtal (${best}) – ${top.map((s) => s.name).join(' och ')} delar på ${Math.round(paid)} kr.`
      );
    }
    finnsTouch(table);
    return table.winner;
  }

  /* Dela ut korten: sju var vid 2–3 spelare, fem var vid 4–6. Resten bildar sjön. */
  function finnsDeal(table) {
    const seats = (table.seats || []).filter((s) => !s.left);
    const handSize = seats.length <= 3 ? FINNS.HAND_SMALL : FINNS.HAND_BIG;
    table.deck = finnsDeck();
    table.sea = [];
    seats.forEach((seat) => {
      seat.hand = [];
      seat.books = [];
      seat.prize = 0;
      seat.out = false;
    });
    for (let round = 0; round < handSize; round += 1) {
      seats.forEach((seat) => {
        if (table.deck.length) seat.hand.push(table.deck.pop());
      });
    }
    table.sea = table.deck;
    table.deck = [];
    table.handSize = handSize;
    /* Slumpad start så att samma spelare inte alltid börjar. */
    const firstIndex = (table.seats || []).indexOf(seats[crypto.randomInt(0, seats.length)]);
    table.turn = firstIndex;
    table.autoAt = now() + FINNS.TURN_MS;
    table.asks = 0;
    table.misses = 0;
    table.lastAsk = null;
    return seats;
  }

  /* Se till att turen står på någon som kan fråga: tom hand drar ur sjön, och
     den som varken har kort eller sjö är ute. */
  function finnsSettleTurn(table) {
    let guard = 0;
    while (table.phase === 'playing' && guard < 10) {
      guard += 1;
      if (finnsShouldFinish(table)) {
        finnsFinish(table);
        return;
      }
      const seat = (table.seats || [])[Number(table.turn)];
      if (!seat || seat.left || seat.out) {
        if (finnsAdvance(table, Number(table.turn)) < 0) return;
        continue;
      }
      if (finnsCards(seat).length) {
        /* Ingen motspelare har kort kvar: då finns ingen att fråga. Har sjön
           kort drar spelaren ett och turen går vidare, annars räknas fyrtalen. */
        const others = (table.seats || []).filter(
          (other) => other !== seat && !other.left && !other.out && finnsCards(other).length
        );
        if (!others.length) {
          if ((table.sea || []).length) {
            seat.hand.push(table.sea.pop());
            finnsLog(table, 'drag', `🃏 Ingen annan hade kort – ${seat.name} drog ett ur sjön.`);
            finnsCollectBooks(table, seat);
            if (finnsAdvance(table, Number(table.turn)) < 0) return;
            continue;
          }
          finnsLog(table, 'slut', 'Ingen hade kort kvar att fråga om – korten är slut.');
          finnsFinish(table);
          return;
        }
        table.autoAt = now() + FINNS.TURN_MS;
        return;
      }
      if ((table.sea || []).length) {
        seat.hand.push(table.sea.pop());
        finnsLog(table, 'drag', `🃏 ${seat.name} hade inga kort och drog ett ur sjön.`);
        if (finnsCollectBooks(table, seat)) table.autoAt = now() + FINNS.TURN_MS;
        continue;
      }
      seat.out = true;
      seat.hand = [];
      finnsLog(table, 'ute', `😶 ${seat.name} har inga kort kvar och är ute ur spelet.`);
      if (finnsAdvance(table, Number(table.turn)) < 0) return;
    }
  }

  /* Ett drag: fråga en motspelare om en valör. Hela regeln ligger här. */
  function finnsAsk(table, seatIndex, targetIndex, rank) {
    const seats = table.seats || [];
    const seat = seats[seatIndex];
    const target = seats[targetIndex];
    const wanted = String(rank || '').toUpperCase();
    if (!seat || seat.left || seat.out) return { error: 'Du är inte med i spelet längre' };
    if (!FINNS.RANKS.includes(wanted)) return { error: 'Okänd valör' };
    if (!target || target === seat) return { error: 'Välj en motspelare att fråga' };
    if (target.left || target.out) return { error: `${target.name} är inte med längre` };
    if (!finnsCards(target).length) return { error: `${target.name} har inga kort – fråga någon annan` };
    if (!finnsRankCount(seat, wanted)) {
      return { error: `Du måste ha minst ett ${wanted} själv för att kunna fråga efter det` };
    }

    table.asks = (Number(table.asks) || 0) + 1;
    const got = finnsCards(target).filter((c) => c.r === wanted);
    table.lastAsk = {
      from: seatIndex,
      fromName: seat.name,
      to: targetIndex,
      toName: target.name,
      rank: wanted,
      hit: got.length > 0,
      count: got.length,
      drawn: null,
      keepsTurn: false,
      at: now()
    };

    if (got.length) {
      target.hand = finnsCards(target).filter((c) => c.r !== wanted);
      seat.hand = finnsCards(seat).concat(got);
      table.misses = 0;
      finnsLog(table, 'hit', `🃏 ${seat.name} frågade ${target.name} om ${wanted} – och fick ${got.length} kort.`);
      finnsCollectBooks(table, seat);
      table.lastAsk.keepsTurn = true;
      finnsSettleTurn(table);
      finnsTouch(table);
      return { hit: true, count: got.length };
    }

    finnsLog(table, 'miss', `🐟 ${target.name}: "Finns i sjön!" – ${seat.name} får dra ett kort.`);
    const drawn = (table.sea || []).pop() || null;
    if (!drawn) {
      /* Sjön är tom: en hel ring utan napp betyder att ingen kan komma
         längre – då räknas fyrtalen och kassan betalas ut. */
      table.misses = (Number(table.misses) || 0) + 1;
      finnsLog(table, 'miss', 'Sjön är tom – turen går vidare.');
      finnsAdvance(table, seatIndex);
      if (Number(table.misses) >= Math.max(2, finnsActiveSeats(table).length)) {
        finnsLog(table, 'slut', 'Ingen kunde fråga sig till fler kort – korten är slut.');
        finnsFinish(table);
        finnsTouch(table);
        return { hit: false, drawn: null };
      }
      finnsSettleTurn(table);
      finnsTouch(table);
      return { hit: false, drawn: null };
    }

    seat.hand.push(drawn);
    table.lastAsk.drawn = drawn.r;
    finnsLog(table, 'drag', `🎣 ${seat.name} drog ${drawn.r}${FINNS_SUIT_SV[drawn.s] || ''} ur sjön.`);
    if (finnsCollectBooks(table, seat)) {
      /* Fyrtal på draget kort – turen stannar kvar. */
    }
    if (drawn.r === wanted) {
      table.lastAsk.keepsTurn = true;
      finnsLog(table, 'hit', `✨ Rätt valör! ${seat.name} får fråga igen.`);
      finnsSettleTurn(table);
      finnsTouch(table);
      return { hit: false, drawn: drawn.r, keepsTurn: true };
    }

    finnsAdvance(table, seatIndex);
    finnsSettleTurn(table);
    finnsTouch(table);
    return { hit: false, drawn: drawn.r, keepsTurn: false };
  }

  /* Har spelaren inte frågat i tid frågar bordet åt hen – en slumpad valör
     från handen till en slumpad motspelare, så matchen aldrig stannar. */
  function finnsAutoAdvance(table) {
    if (!table || table.phase !== 'playing') return;
    let guard = 0;
    while (
      table.phase === 'playing' &&
      Number(table.autoAt) > 0 &&
      now() > Number(table.autoAt) &&
      guard < 4
    ) {
      guard += 1;
      const seatIndex = Number(table.turn);
      const seat = (table.seats || [])[seatIndex];
      if (!seat || seat.left || seat.out || !finnsCards(seat).length) {
        if (finnsAdvance(table, seatIndex) < 0) return;
        continue;
      }
      const ranks = [...new Set(finnsCards(seat).map((c) => c.r))];
      const targets = (table.seats || []).filter(
        (s) => s !== seat && !s.left && !s.out && finnsCards(s).length
      );
      if (!ranks.length || !targets.length) {
        if (finnsAdvance(table, seatIndex) < 0) return;
        continue;
      }
      const rank = ranks[crypto.randomInt(0, ranks.length)];
      const target = targets[crypto.randomInt(0, targets.length)];
      const targetIndex = (table.seats || []).indexOf(target);
      finnsLog(table, 'auto', `⏱ ${seat.name} tvekade – bordet frågade ${target.name} om ${rank}.`);
      const result = finnsAsk(table, seatIndex, targetIndex, rank);
      if (result.error) {
        if (finnsAdvance(table, seatIndex) < 0) return;
      }
    }
  }

  /* Städning: tomma väntrum stängs, stillastående bord avbryts (alla får
     tillbaka insatsen) och gamla bord plockas bort. */
  function finnsSweep() {
    const tables = finnsTables();
    Object.keys(tables).forEach((id) => {
      const table = tables[id];
      if (!table || typeof table !== 'object') {
        delete tables[id];
        markDirty();
        return;
      }
      const touched = Number(table.updatedAt) || Number(table.finishedAt) || Number(table.createdAt) || 0;
      const age = now() - touched;

      if (table.phase === 'done') {
        if (now() - (Number(table.finishedAt) || 0) > FINNS.KEEP_MS) {
          delete tables[id];
          markDirty();
        }
        return;
      }

      const refundSeats = () => {
        (table.seats || []).forEach((seat) => {
          if (seat.left) return;
          const p = db.players[seat.playerId];
          if (p) finnsRefund(p, table.ante);
        });
        table.pot = 0;
        table.prize = 0;
        table.turn = -1;
        table.autoAt = 0;
        table.phase = 'done';
        table.finishedAt = now();
      };

      if (table.phase === 'lobby' && age > FINNS.LOBBY_MS) {
        refundSeats();
        table.expired = true;
        finnsLog(table, 'slut', 'Bordet stängdes – alla fick tillbaka sin insats.');
        finnsTouch(table);
        return;
      }

      if (table.phase === 'playing' && age > FINNS.IDLE_MS) {
        refundSeats();
        table.voided = true;
        finnsLog(table, 'slut', 'Bordet avbröts – alla fick tillbaka sin insats.');
        finnsTouch(table);
      }
    });
  }

  function finnsEmblemOf(playerId) {
    const p = db.players[playerId];
    if (!p) return '';
    const item = ATELJE_BY_ID.get(ateljeLook(p).emblem);
    return item ? item.emoji : '';
  }

  /** Bordet som klienterna ser det. Bara spelarens egen hand lämnas ut. */
  function finnsPublic(table, viewer) {
    const seats = (table.seats || []).map((seat, index) => ({
      index,
      playerId: seat.playerId,
      name: seat.name,
      cards: finnsCards(seat).length,
      books: finnsBooks(seat).slice(),
      bookCount: finnsBooks(seat).length,
      emoji: finnsEmblemOf(seat.playerId) || seat.emoji || '',
      left: !!seat.left,
      out: !!seat.out,
      prize: round2(seat.prize || 0),
      isYou: !!viewer && viewer.id === seat.playerId,
      isHost: table.hostId === seat.playerId,
      isTurn: table.phase === 'playing' && Number(table.turn) === index
    }));
    const me = viewer ? seats.find((s) => s.playerId === viewer.id && !s.left) || null : null;
    const mySeat = me ? (table.seats || [])[me.index] : null;
    const turnSeat = table.phase === 'playing' ? seats[Number(table.turn)] || null : null;
    const autoAt = Number(table.autoAt) || 0;
    const rankOrder = (r) => FINNS.RANKS.indexOf(r);
    const hand = finnsCards(mySeat)
      .slice()
      .sort((a, b) => rankOrder(a.r) - rankOrder(b.r) || a.s - b.s);

    return {
      id: table.id,
      ante: round2(table.ante),
      pot: round2(table.pot || 0),
      prize: round2(table.prize || 0),
      phase: table.phase,
      hostId: table.hostId,
      hostName: table.hostName,
      seats,
      seated: seats.filter((s) => !s.left).length,
      maxSeats: FINNS.MAX_SEATS,
      minSeats: FINNS.MIN_SEATS,
      handSize: Number(table.handSize) || (seats.filter((s) => !s.left).length <= 3 ? FINNS.HAND_SMALL : FINNS.HAND_BIG),
      seaCount: (table.sea || []).length,
      turn: table.phase === 'playing' ? Number(table.turn) : -1,
      turnName: turnSeat ? turnSeat.name : '',
      turnPlayerId: turnSeat ? turnSeat.playerId : null,
      autoAt,
      secondsLeft: autoAt ? Math.max(0, Math.ceil((autoAt - now()) / 1000)) : 0,
      turnMs: FINNS.TURN_MS,
      asks: Number(table.asks) || 0,
      log: (table.log || []).slice(0, 10),
      lastAsk: table.lastAsk && typeof table.lastAsk === 'object' ? table.lastAsk : null,
      winner: table.winner || null,
      winners: Array.isArray(table.winners) ? table.winners : [],
      finishedAt: Number(table.finishedAt) || 0,
      voided: !!table.voided,
      expired: !!table.expired,
      isHost: !!viewer && viewer.id === table.hostId,
      you: me
        ? {
            seat: me.index,
            isTurn: !!turnSeat && turnSeat.playerId === me.playerId,
            cards: me.cards,
            hand,
            books: me.books,
            ranks: [...new Set(hand.map((c) => c.r))],
            targets: seats
              .filter((s) => s.index !== me.index && !s.left && !s.out && s.cards > 0)
              .map((s) => s.index)
          }
        : null,
      serverNow: now()
    };
  }

  function finnsActiveTableOf(player) {
    return (
      Object.values(finnsTables()).find(
        (t) => t && t.phase !== 'done' && t.seats && t.seats.some((s) => s.playerId === player.id && !s.left)
      ) || null
    );
  }

  function finnsLimits() {
    const min = Math.max(1, Math.min(Number(db.settings.minBet) || 10, MAX_STAKE));
    const max = Math.max(min, Math.min(Number(db.settings.maxBet) || MAX_STAKE, MAX_STAKE));
    return { min, max };
  }

  /* ------------------------------ inpostern (om mynt) ------------------------------ */

  /* Sällskapsspelet Inpostern som bord: alla lägger samma insats, får en kod och
     spelar från egna skärmar. Servern delar ut rollerna, så varje enhet bara ser
     sin egen roll och ingen kan tjuvkika på de andras kort. Alla utom inposterna
     får samma ord, inposterna får bara en bred ledtråd.

     En omgång: ledtrådar (ett ord var) → röstning → inposterna gissar ordet.
     Fångas en inposter i röstningen vinner laget; annars får inposterna gissa.
     Laget vinner också om gissningen är fel. Utbetalning: var och en i laget får
     tillbaka dubbelt så mycket som hen satte in, och om inposterna vinner delar de
     hela kassan lika. */
  const INP_GAME = 'inposter';
  const INP = {
    MIN_SEATS: 3,
    MAX_SEATS: 12,
    TWO_IMPOSTERS_FROM: 7, // från och med sju spelare gömmer sig två inposter
    CLUE_MS: 120 * 1000,
    CLUE_TURN_MS: 60 * 1000,
    VOTE_MS: 90 * 1000,
    GUESS_MS: 75 * 1000,
    LOBBY_MS: 20 * 60 * 1000,
    IDLE_MS: 25 * 60 * 1000,
    KEEP_MS: 30 * 60 * 1000,
    LOG_MAX: 24,
    CODE_LETTERS: 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789',
    CREW_PAYOUT: 2
  };
  /* Samma ordlista som public/js/imposter.js – npm run audit jämför dem. */
  const INP_WORDS = [
  { word: "Pizza", hint: "Mat" },
  { word: "Pannkaka", hint: "Mat" },
  { word: "Tacos", hint: "Mat" },
  { word: "Sushi", hint: "Mat" },
  { word: "Glass", hint: "Mat" },
  { word: "Popcorn", hint: "Mat" },
  { word: "Kanelbulle", hint: "Mat" },
  { word: "Köttbullar", hint: "Mat" },
  { word: "Våffla", hint: "Mat" },
  { word: "Sallad", hint: "Mat" },
  { word: "Choklad", hint: "Mat" },
  { word: "Blåbärssoppa", hint: "Mat" },
  { word: "Pingvin", hint: "Djur" },
  { word: "Elefant", hint: "Djur" },
  { word: "Haj", hint: "Djur" },
  { word: "Uggla", hint: "Djur" },
  { word: "Myra", hint: "Djur" },
  { word: "Krokodil", hint: "Djur" },
  { word: "Fjäril", hint: "Djur" },
  { word: "Igelkott", hint: "Djur" },
  { word: "Bläckfisk", hint: "Djur" },
  { word: "Katt", hint: "Djur" },
  { word: "Hund", hint: "Djur" },
  { word: "Häst", hint: "Djur" },
  { word: "Kylskåp", hint: "Sak i hemmet" },
  { word: "Dammsugare", hint: "Sak i hemmet" },
  { word: "Kudde", hint: "Sak i hemmet" },
  { word: "Spegel", hint: "Sak i hemmet" },
  { word: "Brödrost", hint: "Sak i hemmet" },
  { word: "Tvättmaskin", hint: "Sak i hemmet" },
  { word: "Ficklampa", hint: "Sak i hemmet" },
  { word: "Stearinljus", hint: "Sak i hemmet" },
  { word: "Element", hint: "Sak i hemmet" },
  { word: "Tvål", hint: "Sak i hemmet" },
  { word: "Strand", hint: "Plats" },
  { word: "Bibliotek", hint: "Plats" },
  { word: "Simhall", hint: "Plats" },
  { word: "Biograf", hint: "Plats" },
  { word: "Flygplats", hint: "Plats" },
  { word: "Fotbollsplan", hint: "Plats" },
  { word: "Slott", hint: "Plats" },
  { word: "Skogsstig", hint: "Plats" },
  { word: "Zoo", hint: "Plats" },
  { word: "Kajen", hint: "Plats" },
  { word: "Basket", hint: "Sport" },
  { word: "Tennis", hint: "Sport" },
  { word: "Skidåkning", hint: "Sport" },
  { word: "Brottning", hint: "Sport" },
  { word: "Badminton", hint: "Sport" },
  { word: "Orientering", hint: "Sport" },
  { word: "Innebandy", hint: "Sport" },
  { word: "Friidrott", hint: "Sport" },
  { word: "Buss", hint: "Fordon" },
  { word: "Cykel", hint: "Fordon" },
  { word: "Ubåt", hint: "Fordon" },
  { word: "Traktor", hint: "Fordon" },
  { word: "Spårvagn", hint: "Fordon" },
  { word: "Helikopter", hint: "Fordon" },
  { word: "Kanot", hint: "Fordon" },
  { word: "Skoter", hint: "Fordon" },
  { word: "Åska", hint: "Väder" },
  { word: "Snöstorm", hint: "Väder" },
  { word: "Hagel", hint: "Väder" },
  { word: "Dimma", hint: "Väder" },
  { word: "Regnbåge", hint: "Väder" },
  { word: "Värmebölja", hint: "Väder" },
  { word: "Brandman", hint: "Yrke" },
  { word: "Tandläkare", hint: "Yrke" },
  { word: "Frisör", hint: "Yrke" },
  { word: "Pilot", hint: "Yrke" },
  { word: "Bagare", hint: "Yrke" },
  { word: "Astronaut", hint: "Yrke" },
  { word: "Trädgårdsmästare", hint: "Yrke" },
  { word: "Polis", hint: "Yrke" },
  { word: "Regnjacka", hint: "Kläder" },
  { word: "Baddräkt", hint: "Kläder" },
  { word: "Stövel", hint: "Kläder" },
  { word: "Mössa", hint: "Kläder" },
  { word: "Vante", hint: "Kläder" },
  { word: "Kjol", hint: "Kläder" },
  { word: "Schack", hint: "Spel" },
  { word: "Twister", hint: "Spel" },
  { word: "Yatzy", hint: "Spel" },
  { word: "Memory", hint: "Spel" },
  { word: "Kubb", hint: "Spel" },
  { word: "Monopol", hint: "Spel" },
  { word: "Näsa", hint: "Kroppsdel" },
  { word: "Axel", hint: "Kroppsdel" },
  { word: "Tand", hint: "Kroppsdel" },
  { word: "Tumme", hint: "Kroppsdel" },
  { word: "Häl", hint: "Kroppsdel" },
  { word: "Kaktus", hint: "Växt" },
  { word: "Solros", hint: "Växt" },
  { word: "Björk", hint: "Växt" },
  { word: "Ormbunke", hint: "Växt" },
  { word: "Tusensköna", hint: "Växt" },
  { word: "Gitarr", hint: "Instrument" },
  { word: "Trumma", hint: "Instrument" },
  { word: "Fiol", hint: "Instrument" },
  { word: "Trombon", hint: "Instrument" },
  { word: "Munspel", hint: "Instrument" },
  { word: "Drake", hint: "Sagofigur" },
  { word: "Häxa", hint: "Sagofigur" },
  { word: "Trollkarl", hint: "Sagofigur" },
  { word: "Sjöjungfru", hint: "Sagofigur" },
  { word: "Troll", hint: "Sagofigur" },
  { word: "Enhörning", hint: "Sagofigur" },
  { word: "Suddgummi", hint: "Skolsak" },
  { word: "Linjal", hint: "Skolsak" },
  { word: "Whiteboard", hint: "Skolsak" },
  { word: "Pennvässare", hint: "Skolsak" },
  { word: "Skolväska", hint: "Skolsak" }
  ];

  function inpTables() {
    if (!db.inposterTables || typeof db.inposterTables !== 'object') db.inposterTables = {};
    return db.inposterTables;
  }

  function inpTable(id) {
    const key = String(id || '');
    if (!key) return null;
    const table = inpTables()[key];
    return table && typeof table === 'object' ? table : null;
  }

  function inpByCode(code) {
    const wanted = String(code || '').trim().toUpperCase();
    if (!wanted) return null;
    return Object.values(inpTables()).find((t) => t && t.code === wanted && t.phase !== 'done') || null;
  }

  function inpNewCode() {
    const taken = new Set(Object.values(inpTables()).map((t) => t && t.code).filter(Boolean));
    for (let attempt = 0; attempt < 50; attempt += 1) {
      let code = '';
      for (let i = 0; i < 4; i += 1) {
        code += INP.CODE_LETTERS[crypto.randomInt(0, INP.CODE_LETTERS.length)];
      }
      if (!taken.has(code)) return code;
    }
    return 'K' + crypto.randomInt(1000, 9999);
  }

  function inpSeatIndex(table, playerId) {
    return (table.seats || []).findIndex((s) => s.playerId === playerId && !s.left);
  }

  function inpSeatOf(table, playerId) {
    const index = inpSeatIndex(table, playerId);
    return index < 0 ? null : table.seats[index];
  }

  function inpActiveSeats(table) {
    return (table.seats || []).filter((s) => !s.left);
  }

  function inpImposters(table) {
    return (table.seats || []).filter((s) => !s.left && s.imposter);
  }

  /** Ledtrådarna tas i bordets ordning: nästa spelare utan ledtråd är på tur. */
  function inpNextClueSeat(table) {
    if (!table || table.phase !== 'clues') return null;
    return inpActiveSeats(table).find((seat) => !seat.clue) || null;
  }

  function inpClueTurn(table) {
    const next = inpNextClueSeat(table);
    if (!next) return null;
    const seat = (table.seats || []).findIndex((s) => s === next);
    return { playerId: next.playerId, name: next.name, seat };
  }

  function inpLog(table, kind, text) {
    if (!Array.isArray(table.log)) table.log = [];
    table.log.unshift({ t: now(), kind, text });
    table.log = table.log.slice(0, INP.LOG_MAX);
  }

  function inpTouch(table) {
    table.updatedAt = now();
    markDirty();
  }

  /** Tecken som inte ska avgöra om en gissning är rätt. */
  function inpNorm(value) {
    return String(value || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]/g, '')
      .trim();
  }

  function inpTakeAnte(player, amount, table) {
    const ante = round2(amount);
    player.balance = round2(player.balance - ante);
    player.wagered = round2((player.wagered || 0) + ante);
    player.rounds = (player.rounds || 0) + 1;
    bumpGame(player, INP_GAME, 'bet', ante);
    logTransaction(player, 'insats', INP_GAME, -ante, player.balance);
    table.pot = round2((table.pot || 0) + ante);
    return ante;
  }

  function inpPayWin(player, amount) {
    const win = Math.min(round2(amount), CREDIT_MAX);
    if (!(win > 0)) return 0;
    player.balance = round2(player.balance + win);
    player.won = round2((player.won || 0) + win);
    bumpGame(player, INP_GAME, 'win', win);
    logTransaction(player, 'vinst', INP_GAME, win, player.balance);
    return win;
  }

  function inpRefund(player, amount) {
    const back = round2(Math.max(0, Number(amount) || 0));
    if (!back) return 0;
    player.balance = round2(player.balance + back);
    logTransaction(player, 'aterbetalning', INP_GAME, back, player.balance);
    return back;
  }

  function inpEmblemOf(playerId) {
    const p = db.players[playerId];
    if (!p) return '';
    const item = ATELJE_BY_ID.get(ateljeLook(p).emblem);
    return item ? item.emoji : '';
  }

  /** Ny runda på samma bord: nya roller, nytt ord och tomma ledtrådar/röster. */
  function inpDealRound(table) {
    const seats = inpActiveSeats(table);
    const entry = INP_WORDS[crypto.randomInt(0, INP_WORDS.length)];
    const imposters = seats.length >= INP.TWO_IMPOSTERS_FROM ? 2 : 1;
    table.word = entry.word;
    table.hint = entry.hint;
    table.imposterCount = imposters;
    table.phase = 'clues';
    table.phaseAt = now();
    table.autoAt = now() + INP.CLUE_MS;
    table.round = (Number(table.round) || 0) + 1;
    table.result = null;
    table.guessOrder = [];
    seats.forEach((seat) => {
      seat.imposter = false;
      seat.clue = '';
      seat.vote = null;
      seat.guess = '';
    });
    /* Dra inposterna ur den blandade spelarlistan – aldrig samma metod som
       ordningen i bordet. */
    const pool = seats.map((seat) => seat.playerId);
    for (let i = 0; i < imposters && pool.length; i += 1) {
      const pick = crypto.randomInt(0, pool.length);
      const playerId = pool.splice(pick, 1)[0];
      const seat = seats.find((s) => s.playerId === playerId);
      if (seat) seat.imposter = true;
    }
    table.log = [];
    inpLog(table, 'start', `🎭 Omgång ${table.round}: rollerna är delade. ${imposters === 1 ? 'En inposter' : 'Två inposter'} gömmer sig bland ${seats.length} spelare.`);
    const first = seats.find((seat) => !seat.clue);
    inpLog(
      table,
      'start',
      `💬 Ledtrådarna tas i tur och ordning – ${first ? first.name + ' börjar' : 'alla får ett ord var'}.`
    );
    inpTouch(table);
  }

  /** Räkna rösterna och avgör om inposterna åkte fast. */
  function inpTally(table) {
    const seats = inpActiveSeats(table);
    const counts = seats.map((seat) => ({ seat, votes: 0 }));
    seats.forEach((seat) => {
      const target = Number(seat.vote);
      const row = counts.find((c) => c.seat === seats[target]);
      if (row) row.votes += 1;
    });
    counts.sort((a, b) => b.votes - a.votes);
    const top = counts.filter((c) => c.votes > 0 && c.votes === (counts[0] ? counts[0].votes : 0));
    const caught = top.length === 1 && top[0].seat.imposter ? top[0].seat : null;
    table.voteTally = counts.map((c) => ({
      playerId: c.seat.playerId,
      name: c.seat.name,
      votes: c.votes,
      imposter: !!c.seat.imposter
    }));
    if (caught) {
      inpFinish(table, {
        crewWin: true,
        reason: 'fångad',
        caught: { playerId: caught.playerId, name: caught.name }
      });
      return;
    }
    /* Ingen inposter åkte fast – nu får inposterna en chans att gissa ordet. */
    table.phase = 'guess';
    table.phaseAt = now();
    table.autoAt = now() + INP.GUESS_MS;
    table.guessOrder = [];
    inpLog(
      table,
      'röst',
      top.length
        ? `🗳 Rösterna var delade – ingen inposter åkte fast. Inposterna får gissa ordet.`
        : `🗳 Ingen röst lades – inposterna får gissa ordet.`
    );
    inpTouch(table);
  }

  /** Gissningsfasen är klar: rätt gissning = inposterna vinner, annars laget. */
  function inpSettleGuess(table) {
    const imposters = inpImposters(table);
    const guesses = imposters.map((seat) => ({
      playerId: seat.playerId,
      name: seat.name,
      guess: String(seat.guess || '').slice(0, 40),
      correct: inpNorm(seat.guess) === inpNorm(table.word) && !!seat.guess
    }));
    const hit = guesses.find((g) => g.correct);
    inpFinish(table, {
      crewWin: !hit,
      reason: hit ? 'rätt gissning' : 'fel gissning',
      guesses
    });
  }

  /* Allt avgörs och betalas ut här: laget får dubbelt igen, inposterna delar
     kassan. Avbrutet spel betalar tillbaka insatserna. */
  function inpFinish(table, outcome) {
    if (table.phase === 'done') return table.result;
    const seats = inpActiveSeats(table);
    const imposters = seats.filter((s) => s.imposter);
    const crew = seats.filter((s) => !s.imposter);
    const pot = round2(table.pot || 0);
    const payouts = [];
    let paid = 0;

    table.phase = 'done';
    table.autoAt = 0;
    table.finishedAt = now();
    table.pot = 0;

    if (outcome.voided) {
      seats.forEach((seat) => {
        const p = db.players[seat.playerId];
        if (!p) return;
        const back = inpRefund(p, table.ante);
        if (back > 0) payouts.push({ playerId: seat.playerId, name: seat.name, amount: back, kind: 'aterbetalning' });
      });
      table.result = {
        crewWin: false,
        voided: true,
        reason: outcome.reason || 'avbruten',
        word: table.word,
        imposters: imposters.map((s) => ({ playerId: s.playerId, name: s.name })).concat(
          (outcome.imposters || []).map((name) => ({ name }))
        ),
        payouts
      };
      table.prize = 0;
      inpLog(table, 'slut', '↩ Spelet avbröts – alla fick tillbaka sin insats.');
      inpTouch(table);
      return table.result;
    }

    if (outcome.crewWin) {
      /* Laget får dubbelt så mycket som de satte in. */
      const share = round2(table.ante * INP.CREW_PAYOUT);
      crew.forEach((seat) => {
        const p = db.players[seat.playerId];
        if (!p || p.banned) return;
        const got = inpPayWin(p, share);
        if (got > 0) {
          paid = round2(paid + got);
          payouts.push({ playerId: seat.playerId, name: seat.name, amount: got, kind: 'vinst' });
        }
      });
    } else {
      /* Inposterna delar hela kassan lika. */
      const share = imposters.length ? round2(pot / imposters.length) : 0;
      imposters.forEach((seat, i) => {
        const p = db.players[seat.playerId];
        if (!p || p.banned) return;
        const amount = round2(i === imposters.length - 1 ? Math.max(0, pot - share * i) : share);
        const got = inpPayWin(p, amount);
        if (got > 0) {
          paid = round2(paid + got);
          payouts.push({ playerId: seat.playerId, name: seat.name, amount: got, kind: 'vinst' });
        }
      });
    }

    table.prize = paid;
    table.result = {
      crewWin: !!outcome.crewWin,
      reason: outcome.reason || '',
      word: table.word,
      hint: table.hint,
      caught: outcome.caught || null,
      guesses: outcome.guesses || [],
      votes: table.voteTally || [],
      imposters: imposters.map((s) => ({ playerId: s.playerId, name: s.name })),
      crew: crew.map((s) => ({ playerId: s.playerId, name: s.name })),
      payouts,
      pot
    };
    if (outcome.crewWin) {
      inpLog(
        table,
        'vinst',
        `🏆 Laget vann! ${crew.length} spelare fick ${Math.round(table.ante * INP.CREW_PAYOUT)} kr var. Ordet var ${table.word}.`
      );
    } else {
      inpLog(
        table,
        'vinst',
        `🎭 Inposterna vann – ${imposters.map((s) => s.name).join(' och ')} delar ${Math.round(paid)} kr. Ordet var ${table.word}.`
      );
    }
    inpTouch(table);
    return table.result;
  }

  /* Har någon inte hunnit agera går fasen vidare ändå, så ett glömt bord inte
     låser sig. */
  function inpAutoAdvance(table) {
    if (!table || table.phase === 'done' || table.phase === 'lobby') return;
    let guard = 0;
    while (table.phase !== 'done' && table.phase !== 'lobby' && Number(table.autoAt) > 0 && now() > Number(table.autoAt) && guard < 3) {
      guard += 1;
      const seats = inpActiveSeats(table);
      if (table.phase === 'clues') {
        const missing = seats.filter((s) => !s.clue).length;
        if (missing) inpLog(table, 'auto', `⏱ ${missing} hann inte ge sin ledtråd – vi går vidare till röstningen.`);
        table.phase = 'vote';
        table.phaseAt = now();
        table.autoAt = now() + INP.VOTE_MS;
        inpTouch(table);
        continue;
      }
      if (table.phase === 'vote') {
        inpLog(table, 'auto', '⏱ Tiden gick – rösterna räknas som de är.');
        inpTally(table);
        continue;
      }
      if (table.phase === 'guess') {
        inpLog(table, 'auto', '⏱ Tiden gick – inposterna hann inte gissa.');
        inpSettleGuess(table);
        continue;
      }
    }
  }

  function inpSweep() {
    const tables = inpTables();
    Object.keys(tables).forEach((id) => {
      const table = tables[id];
      if (!table || typeof table !== 'object') {
        delete tables[id];
        markDirty();
        return;
      }
      const touched = Number(table.updatedAt) || Number(table.finishedAt) || Number(table.createdAt) || 0;
      const age = now() - touched;

      if (table.phase === 'done') {
        if (now() - (Number(table.finishedAt) || 0) > INP.KEEP_MS) {
          delete tables[id];
          markDirty();
        }
        return;
      }
      if (table.phase === 'lobby' && age > INP.LOBBY_MS) {
        (table.seats || []).forEach((seat) => {
          if (seat.left) return;
          const p = db.players[seat.playerId];
          if (p) inpRefund(p, table.ante);
        });
        table.pot = 0;
        table.phase = 'done';
        table.expired = true;
        table.finishedAt = now();
        inpLog(table, 'slut', 'Bordet stängdes – alla fick tillbaka sin insats.');
        inpTouch(table);
        return;
      }
      if (table.phase !== 'done' && age > INP.IDLE_MS) {
        inpFinish(table, { voided: true, reason: 'stilla bord' });
      }
    });
  }

  /** Bordsläget som varje spelare ser det – bara den egna rollen lämnas ut. */
  function inpPublic(table, viewer) {
    const seats = (table.seats || []).map((seat, index) => ({
      index,
      playerId: seat.playerId,
      name: seat.name,
      emoji: seat.emoji || inpEmblemOf(seat.playerId),
      left: !!seat.left,
      isYou: !!viewer && viewer.id === seat.playerId,
      isHost: table.hostId === seat.playerId,
      hasClue: !!seat.clue,
      hasVoted: seat.vote !== null && seat.vote !== undefined,
      imposter: table.phase === 'done' && !!seat.imposter,
      prize: round2((table.result && (table.result.payouts || []).find((p) => p.playerId === seat.playerId) || {}).amount || 0)
    }));
    const me = viewer ? seats.find((s) => s.playerId === viewer.id && !s.left) || null : null;
    const mySeat = me ? (table.seats || [])[me.index] : null;
    const phase = table.phase;
    /* Ledtrådarna visas allt eftersom de ges – då är det tydligt vems tur det är. */
    const showClues = phase === 'clues' || phase === 'vote' || phase === 'guess' || phase === 'done';
    const turn = inpClueTurn(table);
    const autoAt = Number(table.autoAt) || 0;
    const isImposter = !!mySeat && !!mySeat.imposter;

    return {
      id: table.id,
      code: table.code,
      ante: round2(table.ante),
      pot: round2(table.pot || 0),
      prize: round2(table.prize || 0),
      phase,
      round: Number(table.round) || 0,
      hostId: table.hostId,
      hostName: table.hostName,
      isHost: !!viewer && viewer.id === table.hostId,
      seats,
      seated: seats.filter((s) => !s.left).length,
      minSeats: INP.MIN_SEATS,
      maxSeats: INP.MAX_SEATS,
      imposterCount: Number(table.imposterCount) || (seats.filter((s) => !s.left).length >= INP.TWO_IMPOSTERS_FROM ? 2 : 1),
      crewPayout: round2(table.ante * INP.CREW_PAYOUT),
      clueTurn: turn ? { ...turn, isYou: !!viewer && viewer.id === turn.playerId } : null,
      autoAt,
      secondsLeft: autoAt ? Math.max(0, Math.ceil((autoAt - now()) / 1000)) : 0,
      phaseMs: phase === 'clues' ? INP.CLUE_MS : phase === 'vote' ? INP.VOTE_MS : phase === 'guess' ? INP.GUESS_MS : 0,
      clues: showClues
        ? (table.seats || [])
            .filter((s) => !s.left)
            .map((s) => ({ playerId: s.playerId, name: s.name, clue: s.clue || '' }))
        : [],
      log: (table.log || []).slice(0, 10),
      result: phase === 'done' ? table.result || null : null,
      /* Ordet är hemligt för inposterna ända till slutet. */
      word: !mySeat || isImposter ? (phase === 'done' ? table.word : null) : table.word,
      hint: isImposter || phase === 'done' ? table.hint : null,
      you: me
        ? {
            seat: me.index,
            isImposter,
            isHost: !!viewer && viewer.id === table.hostId,
            clue: mySeat.clue || '',
            hasVoted: mySeat.vote !== null && mySeat.vote !== undefined,
            votedFor: mySeat.vote === null || mySeat.vote === undefined ? null : Number(mySeat.vote),
            guess: mySeat.guess || '',
            canClue: phase === 'clues' && !mySeat.clue && !!turn && !!viewer && turn.playerId === viewer.id,
            canVote: phase === 'vote' && (mySeat.vote === null || mySeat.vote === undefined),
            canGuess: phase === 'guess' && isImposter && !mySeat.guess
          }
        : null,
      serverNow: now()
    };
  }

  function inpActiveTableOf(player) {
    return (
      Object.values(inpTables()).find(
        (t) => t && t.phase !== 'done' && t.seats && t.seats.some((s) => s.playerId === player.id && !s.left)
      ) || null
    );
  }

  function inpLimits() {
    const min = Math.max(1, Math.min(Number(db.settings.minBet) || 10, MAX_STAKE));
    const max = Math.max(min, Math.min(Number(db.settings.maxBet) || MAX_STAKE, MAX_STAKE));
    return { min, max };
  }

  /** Har alla gjort sitt i den här fasen? */
  function inpAllActed(table) {
    const seats = inpActiveSeats(table);
    if (table.phase === 'clues') return seats.length > 0 && seats.every((s) => !!s.clue);
    if (table.phase === 'vote') return seats.length > 0 && seats.every((s) => s.vote !== null && s.vote !== undefined);
    if (table.phase === 'guess') {
      const imposters = inpImposters(table);
      return imposters.length > 0 && imposters.every((s) => !!s.guess);
    }
    return false;
  }

  /** Flyttar spelet vidare så fort alla har agerat. */
  function inpAdvanceIfReady(table) {
    if (table.phase === 'clues' && inpAllActed(table)) {
      table.phase = 'vote';
      table.phaseAt = now();
      table.autoAt = now() + INP.VOTE_MS;
      inpLog(table, 'fas', '🗳 Alla har gett sin ledtråd – dags att rösta.');
      inpTouch(table);
      return;
    }
    if (table.phase === 'vote' && inpAllActed(table)) {
      inpTally(table);
      return;
    }
    if (table.phase === 'guess' && inpAllActed(table)) {
      inpSettleGuess(table);
    }
  }

  /* ------------------------------ roulette mot varandra ------------------------------ */

  /* Ett bord där flera spelare satsar på samma hjul. Alla lägger sina marker
     under en satsningsfas, servern drar numret och betalar ut med samma fasta
     odds som ensamspelet – men utan tur, så alla vid bordet ser exakt samma
     siffror och får samma betalt för samma satsning. */
  const RUB_GAME = 'roulettebord';
  const RUB = {
    MAX_SEATS: 8,
    MAX_BETS: 4, // samma tak som ensamspelet
    BET_MS: 30 * 1000, // tid att lägga sina marker
    RESULT_MS: 7 * 1000, // tid att se snurret innan nästa runda
    IDLE_MS: 20 * 60 * 1000, // tomt bord stängs
    LOG_MAX: 18,
    PAYOUTS: { straight: 36, zero: 36, dozen: 3, column: 3, even: 2 }
  };

  const RUB_RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
  const RUB_KEYS = new Set([
    ...Array.from({ length: 37 }, (_, n) => 'n:' + n),
    'odd',
    'even',
    'low',
    'high',
    'dozen1',
    'dozen2',
    'dozen3',
    'col1',
    'col2',
    'col3'
  ]);

  /* Samma utbetalningar som public/js/roulette.js. Turen (rouletteLuck) gäller
     bara när man spelar själv – vid ett bord får alla samma fasta odds, annars
     skulle två spelare vid samma hjul få olika betalt för samma satsning. */
  function rubPays(key, n) {
    const k = String(key || '');
    if (k === 'n:0') return n === 0 ? RUB.PAYOUTS.zero : 0;
    if (k.startsWith('n:')) {
      const value = Number(k.slice(2));
      return Number.isFinite(value) && value === n ? RUB.PAYOUTS.straight : 0;
    }
    if (k === 'odd') return n !== 0 && n % 2 === 1 ? RUB.PAYOUTS.even : 0;
    if (k === 'even') return n !== 0 && n % 2 === 0 ? RUB.PAYOUTS.even : 0;
    if (k === 'low') return n >= 1 && n <= 18 ? RUB.PAYOUTS.even : 0;
    if (k === 'high') return n >= 19 && n <= 36 ? RUB.PAYOUTS.even : 0;
    if (k === 'dozen1') return n >= 1 && n <= 12 ? RUB.PAYOUTS.dozen : 0;
    if (k === 'dozen2') return n >= 13 && n <= 24 ? RUB.PAYOUTS.dozen : 0;
    if (k === 'dozen3') return n >= 25 && n <= 36 ? RUB.PAYOUTS.dozen : 0;
    if (k === 'col1') return n !== 0 && n % 3 === 1 ? RUB.PAYOUTS.column : 0;
    if (k === 'col2') return n !== 0 && n % 3 === 2 ? RUB.PAYOUTS.column : 0;
    if (k === 'col3') return n !== 0 && n % 3 === 0 ? RUB.PAYOUTS.column : 0;
    return 0;
  }

  /** Färg och namn på en ficka, till loggen och vyn. */
  function rubPocket(n) {
    if (n === 0) return { color: 'green', name: 'grönt' };
    return { color: RUB_RED.has(n) ? 'red' : 'black', name: RUB_RED.has(n) ? 'rött' : 'svart' };
  }

  function rubTables() {
    if (!db.rouletteTables || typeof db.rouletteTables !== 'object') db.rouletteTables = {};
    return db.rouletteTables;
  }

  function rubTable(id) {
    const key = String(id || '');
    if (!key) return null;
    const table = rubTables()[key];
    return table && typeof table === 'object' ? table : null;
  }

  function rubSeats(table) {
    return (table.seats || []).filter((seat) => !seat.left);
  }

  function rubSeatOf(table, playerId) {
    return (table.seats || []).find((seat) => seat.playerId === playerId && !seat.left) || null;
  }

  /** Bordet spelaren redan sitter vid, om något. */
  function rubActiveTableOf(player) {
    if (!player) return null;
    const tables = Object.values(rubTables()).filter((t) => t && typeof t === 'object' && !t.closed);
    return tables.find((t) => rubSeatOf(t, player.id)) || null;
  }

  function rubLog(table, kind, text) {
    if (!Array.isArray(table.log)) table.log = [];
    table.log.unshift({ t: now(), kind, text });
    table.log = table.log.slice(0, RUB.LOG_MAX);
  }

  function rubTouch(table) {
    table.updatedAt = now();
    markDirty();
  }

  function rubLimits() {
    const min = Math.max(1, Math.round(Number(db.settings.minBet) || 10));
    const max = Math.max(min, Math.round(Math.min(MAX_STAKE, Number(db.settings.maxBet) || MAX_STAKE)));
    return { min, max };
  }

  /* Insatsen dras precis som i ensamspelet: saldo, statistik och en rad i
     spelloggen. Rundorna räknas i stället när hjulet snurrar, så en spelare
     som ändrar sina marker tio gånger inte får tio rundor. */
  function rubTake(player, amount) {
    const bet = round2(Math.max(0, Number(amount) || 0));
    if (!(bet > 0)) return 0;
    player.balance = round2(player.balance - bet);
    player.wagered = round2((player.wagered || 0) + bet);
    bumpGame(player, RUB_GAME, 'bet', bet);
    logTransaction(player, 'insats', RUB_GAME, -bet, player.balance);
    return bet;
  }

  function rubPay(player, amount) {
    const win = Math.min(round2(Math.max(0, Number(amount) || 0)), CREDIT_MAX);
    if (!(win > 0)) return 0;
    player.balance = round2(player.balance + win);
    player.won = round2((player.won || 0) + win);
    bumpGame(player, RUB_GAME, 'win', win);
    logTransaction(player, 'vinst', RUB_GAME, win, player.balance);
    return win;
  }

  function rubRefund(player, amount) {
    const back = round2(Math.max(0, Number(amount) || 0));
    if (!(back > 0)) return 0;
    player.balance = round2(player.balance + back);
    logTransaction(player, 'aterbetalning', RUB_GAME, back, player.balance);
    return back;
  }

  /** Rensar en markeringskarta: bara kända vad med positiva heltal. */
  function rubCleanChips(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    Object.keys(raw).forEach((key) => {
      if (!RUB_KEYS.has(key)) return;
      const amount = Math.round(Number(raw[key]) || 0);
      if (amount > 0) out[key] = amount;
    });
    return out;
  }

  /* ------------------------- ensamspelet (servern drar) -------------------------
     Klienten skickar bara sina marker. Servern drar numret, räknar vinsten med
     samma odds och samma tur som vyn visar och betalar ut direkt – det finns
     alltså ingen vinst att "hitta på" i webbläsaren. */
  function rusBoost(player) {
    const setting = Math.min(3, Math.max(0.1, Number(db.settings.rouletteLuck) || 1));
    return Math.max(1, playerLuck(player, db.settings) * setting);
  }

  /** Vad markerna ger på ett givet nummer, med turen inräknad. */
  function rusPayout(player, chips, n) {
    const boost = rusBoost(player);
    let payout = 0;
    Object.keys(chips || {}).forEach((key) => {
      const bet = Number(chips[key]) || 0;
      if (!(bet > 0)) return;
      const mult = rubPays(key, n);
      if (!(mult > 0)) return;
      const win = bet * mult;
      /* Turen gäller bara de smala vaden – och bara vinsten över insatsen. */
      const narrow = key === 'n:0' || key.startsWith('n:');
      payout += narrow ? bet + (win - bet) * boost : win;
    });
    return Math.round(payout);
  }

  /** En ficka där markerna inte ger något alls (tvingad förlust). */
  function rusLosingPocket(chips) {
    let best = 0;
    let least = Infinity;
    for (let n = 0; n < 37; n += 1) {
      let wins = 0;
      Object.keys(chips || {}).forEach((key) => {
        if (rubPays(key, n) > 0) wins += 1;
      });
      if (wins === 0) return n;
      if (wins < least) {
        least = wins;
        best = n;
      }
    }
    return best;
  }

  /** Plockar bort en tvingad förlust när den slagit till (en snurr, inte fler). */
  function consumeRouletteRig(player, amount) {
    const pending = activeRig(player.id);
    if (!pending) return null;
    rouletteRigLog().unshift({
      playerId: player.id,
      playerName: player.name,
      mode: pending.mode,
      at: now(),
      stake: amount
    });
    db.rouletteRigLog = rouletteRigLog().slice(0, 40);
    if (pending.mode === 'loseAlways') {
      pending.at = now();
      pending.used = (pending.used || 0) + 1;
    } else {
      delete rouletteRigMap()[player.id];
    }
    return 'lose';
  }

  function rubChipsTotal(chips) {
    return round2(Object.keys(chips || {}).reduce((sum, key) => sum + (Number(chips[key]) || 0), 0));
  }

  function rubBetCount(chips) {
    return Object.keys(chips || {}).filter((key) => (Number(chips[key]) || 0) > 0).length;
  }

  /**
   * Spelarens marker för den här rundan. Insatsen är ett totalbelopp, inte en
   * summa klick: skickar man 300 kr när man redan lagt 100 dras bara 200 till,
   * och tar man bort marker får man tillbaka dem direkt. Då kan klienten skicka
   * hela sin karta vid varje klick utan att något dubbeldras.
   */
  function rubSetBets(table, player, rawChips) {
    const seat = rubSeatOf(table, player.id);
    if (!seat) return { status: 404, error: 'Du sitter inte vid bordet' };
    if (table.phase !== 'betting') return { status: 409, error: 'Hjulet snurrar – vänta till nästa runda' };
    /* Ett okänt vad (t.ex. rött, som togs bort) ska sägas rakt ut i stället för
       att tystas bort – annars ser spelaren bara att markerna försvann. */
    const unknown = rawChips && typeof rawChips === 'object'
      ? Object.keys(rawChips).filter((key) => !RUB_KEYS.has(key))
      : [];
    if (unknown.length) {
      return { status: 400, error: `Det går inte att satsa på ${unknown.join(', ')}` };
    }
    const chips = rubCleanChips(rawChips);
    if (rubBetCount(chips) > RUB.MAX_BETS) {
      return { status: 400, error: `Högst ${RUB.MAX_BETS} olika vad per snurr` };
    }
    const { min, max } = rubLimits();
    const total = rubChipsTotal(chips);
    if (total > 0 && total < min) return { status: 400, error: `Minsta insats är ${min} kr` };
    if (total > max) return { status: 400, error: `Högsta insats är ${max} kr` };

    const before = round2(seat.staked || 0);
    const delta = round2(total - before);
    if (delta > player.balance) {
      return { status: 400, error: 'Du har inte tillräckligt med spelmynt' };
    }
    if (delta > 0) rubTake(player, delta);
    else if (delta < 0) rubRefund(player, -delta);

    seat.chips = chips;
    seat.staked = total;
    seat.payout = 0;
    seat.readyAt = total > 0 ? now() : 0;
    rubTouch(table);
    return { status: 200, table };
  }

  /** Alla som sitter vid bordet och har lagt minst en marker. */
  function rubReady(table) {
    return rubSeats(table).filter((seat) => round2(seat.staked || 0) > 0);
  }

  /** Hjulet snurrar: ett nummer för hela bordet, sedan betalas alla ut. */
  function rubSpin(table) {
    const n = crypto.randomInt(0, 37);
    const pocket = rubPocket(n);
    const results = [];
    rubSeats(table).forEach((seat) => {
      const staked = round2(seat.staked || 0);
      const chips = seat.chips || {};
      let payout = 0;
      Object.keys(chips).forEach((key) => {
        const mult = rubPays(key, n);
        if (mult > 0) payout += (Number(chips[key]) || 0) * mult;
      });
      payout = round2(payout);
      const player = db.players[seat.playerId];
      if (staked > 0 && player && !player.banned) {
        player.rounds = (player.rounds || 0) + 1;
        if (payout > 0) rubPay(player, payout);
      }
      seat.payout = payout;
      seat.total = round2((seat.total || 0) + payout - staked);
      seat.chips = {};
      seat.staked = 0;
      seat.readyAt = 0;
      if (staked > 0) {
        results.push({
          playerId: seat.playerId,
          name: seat.name,
          staked,
          payout,
          net: round2(payout - staked)
        });
      }
    });

    table.number = n;
    table.phase = 'result';
    table.resultUntil = now() + RUB.RESULT_MS;
    table.spins = (Number(table.spins) || 0) + 1;
    table.lastResults = results;

    const winners = results.filter((r) => r.payout > 0);
    const winText = winners.length
      ? winners.map((r) => `${r.name} +${Math.round(r.payout)} kr`).join(' · ')
      : 'ingen vann';
    rubLog(
      table,
      'snurr',
      `🎡 Snurr ${table.spins}: ${n} ${pocket.name} – ${winText}${
        winners.length ? '' : ' (alla förlorade sina marker)'
      }`
    );
    rubTouch(table);
    return n;
  }

  function rubNextRound(table) {
    table.round = (Number(table.round) || 1) + 1;
    table.phase = 'betting';
    table.number = null;
    table.deadline = now() + RUB.BET_MS;
    table.resultUntil = 0;
    (table.seats || []).forEach((seat) => {
      seat.chips = {};
      seat.staked = 0;
      seat.payout = 0;
      seat.readyAt = 0;
    });
    rubLog(table, 'fas', `🃏 Runda ${table.round} – lägg dina marker (${Math.round(RUB.BET_MS / 1000)} sekunder).`);
    rubTouch(table);
  }

  /**
   * Driver bordet framåt: snurrar när alla lagt sina marker (eller när tiden
   * är ute) och startar nästa runda när resultatet visats klart. Körs vid varje
   * anrop till bordet, så alla klienter ser samma sak även om en spelare
   * stänger sin flik.
   */
  function rubSweep(table) {
    if (!table || table.closed) return;
    let guard = 0;
    while (guard < 4) {
      guard += 1;
      const t = now();
      if (table.phase === 'betting') {
        const seats = rubSeats(table);
        if (!seats.length) return;
        const ready = rubReady(table).length;
        const everyone = ready > 0 && ready === seats.length;
        if (!everyone && t < Number(table.deadline || 0)) return;
        if (!ready) {
          /* Ingen har lagt något – förläng utan att snurra. */
          table.deadline = t + RUB.BET_MS;
          rubTouch(table);
          return;
        }
        rubSpin(table);
        continue;
      }
      if (table.phase === 'result') {
        if (t < Number(table.resultUntil || 0)) return;
        rubNextRound(table);
        return;
      }
      return;
    }
  }

  /** Städar bort bord som ingen sitter vid och bord som legat stilla. */
  function rubSweepAll() {
    const tables = rubTables();
    const t = now();
    Object.keys(tables).forEach((id) => {
      const table = tables[id];
      if (!table || typeof table !== 'object') {
        delete tables[id];
        markDirty();
        return;
      }
      if (!rubSeats(table).length) {
        delete tables[id];
        markDirty();
        return;
      }
      if (t - (Number(table.updatedAt) || t) > RUB.IDLE_MS) {
        rubSeats(table).forEach((seat) => {
          const player = db.players[seat.playerId];
          if (player && round2(seat.staked || 0) > 0) rubRefund(player, seat.staked);
          seat.staked = 0;
          seat.chips = {};
        });
        table.closed = true;
        rubLog(table, 'slut', 'Bordet stängdes efter en lång paus – insatserna betalades tillbaka.');
        rubTouch(table);
      }
    });
  }

  /** Bordet som alla klienter ser det – numret avslöjas först när det snurrat. */
  function rubPublic(table, viewer) {
    const results = Array.isArray(table.lastResults) ? table.lastResults : [];
    const seats = (table.seats || [])
      .filter((seat) => !seat.left)
      .map((seat, index) => {
        const result = results.find((r) => r.playerId === seat.playerId) || null;
        return {
          index,
          playerId: seat.playerId,
          name: seat.name,
          isYou: !!viewer && viewer.id === seat.playerId,
          isHost: table.hostId === seat.playerId,
          chips: seat.chips && typeof seat.chips === 'object' ? seat.chips : {},
          staked: round2(seat.staked || 0),
          ready: round2(seat.staked || 0) > 0,
          payout: round2(seat.payout || 0),
          total: round2(seat.total || 0),
          net: result ? result.net : 0,
          result
        };
      });
    const me = viewer ? seats.find((s) => s.playerId === viewer.id) || null : null;
    const deadline = Number(table.deadline) || 0;
    const resultUntil = Number(table.resultUntil) || 0;
    const countdown = table.phase === 'result' ? resultUntil : deadline;
    const number = Number.isInteger(table.number) ? table.number : null;
    return {
      id: table.id,
      phase: table.phase === 'result' ? 'result' : 'betting',
      round: Number(table.round) || 1,
      spins: Number(table.spins) || 0,
      number,
      color: number === null ? null : rubPocket(number).color,
      deadline,
      resultUntil,
      secondsLeft: countdown ? Math.max(0, Math.ceil((countdown - now()) / 1000)) : 0,
      betMs: RUB.BET_MS,
      resultMs: RUB.RESULT_MS,
      maxBets: RUB.MAX_BETS,
      seats,
      seated: seats.length,
      maxSeats: RUB.MAX_SEATS,
      pot: round2(seats.reduce((sum, s) => sum + s.staked, 0)),
      paid: round2(seats.reduce((sum, s) => sum + s.payout, 0)),
      lastResults: results,
      log: (table.log || []).slice(0, 8),
      hostId: table.hostId,
      hostName: table.hostName,
      isHost: !!viewer && viewer.id === table.hostId,
      you: me,
      limits: rubLimits(),
      serverNow: now()
    };
  }

  /* Gemensamma kontroller för bordsanropen – samma regler som de andra borden. */
  function rubPlayerOrError(req, res) {
    const player = findPlayerByToken(req);
    if (!player) {
      json(res, 401, { error: 'Ingen giltig session' });
      return null;
    }
    if (player.banned) {
      json(res, 403, { error: 'Kontot är avstängt', banned: true });
      return null;
    }
    if (isPaused(player)) {
      json(res, 403, pausedBody(player));
      return null;
    }
    if (accountBlocked(player)) {
      json(res, 403, { error: ACCOUNT_REQUIRED, needAccount: true });
      return null;
    }
    return player;
  }

  /* ------------------------------ hästarna ------------------------------ */

  /* Åtta hästar med fasta odds. Sannolikheten att en häst vinner är
     (1/odds) delat med summan av alla (1/odds) – alltså exakt den chans
     oddsen utlovar. Summan ligger på 0,748, så varje satsad krona får
     1/0,748 = 133,7 % tillbaka i snitt: hästen är ett av spelen där
     spelaren går plus över tid, precis som slotsen. Oddsen är desamma i
     varje lopp, och turen (gummibandet) rör dem inte – det som står på
     hästen är det som betalas ut. */
  const HAST_GAME = 'hast';

  function hastPlayerOrError(req, res) {
    return rubPlayerOrError(req, res);
  }

  /* Ett lopp dras med samma vikter som oddsen anger. */
  function hastDraw() {
    const weights = HAST_BOOK.map((h) => Math.round(h.chance * 100000));
    const total = weights.reduce((sum, w) => sum + w, 0);
    let ticket = crypto.randomInt(0, total);
    for (let i = 0; i < weights.length; i += 1) {
      ticket -= weights[i];
      if (ticket < 0) return i;
    }
    return weights.length - 1;
  }

  /* Vinnaren först, resten i slumpad ordning – klienten ritar loppet
     efter den här ordningen, så det som syns på banan är det som gällde. */
  function hastOrder(winner) {
    const rest = HAST_BOOK.map((h, i) => i).filter((i) => i !== winner);
    for (let i = rest.length - 1; i > 0; i -= 1) {
      const j = crypto.randomInt(0, i + 1);
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    return [winner, ...rest];
  }

  function hastBook() {
    const { min, max } = rubLimits();
    const stake = Math.max(min, Math.min(max, Math.round(Number(db.settings.minBet) || 25)));
    return {
      ok: true,
      horses: HAST_BOOK.map((h, i) => ({
        id: h.id,
        no: i + 1,
        name: h.name,
        emoji: h.emoji,
        color: h.color,
        odds: h.odds,
        percent: Math.round(h.chance * 1000) / 10
      })),
      rtp: Math.round(HAST_RTP * 1000) / 10,
      min,
      max,
      stake
    };
  }

/* ------------------------------ ateljén ------------------------------ */

/* Katalogen över allt man kan köpa i ateljén. Samma lista finns i
   public/js/look.js (klienten behöver den för att rita), och npm run audit
   jämför de två – priser och ägande avgörs alltid här på servern. */
const ATELJE_ITEMS = [
/* Figur – den som sitter på avataren */
{ id: 'fox', kind: 'emblem', name: 'Räven', emoji: '🦊', price: 0 },
{ id: 'panda', kind: 'emblem', name: 'Pandan', emoji: '🐼', price: 150 },
{ id: 'bee', kind: 'emblem', name: 'Biet', emoji: '🐝', price: 200 },
{ id: 'frog', kind: 'emblem', name: 'Grodan', emoji: '🐸', price: 250 },
{ id: 'owl', kind: 'emblem', name: 'Ugglan', emoji: '🦉', price: 400 },
{ id: 'octopus', kind: 'emblem', name: 'Bläckfisken', emoji: '🐙', price: 500 },
{ id: 'tiger', kind: 'emblem', name: 'Tigern', emoji: '🐯', price: 700 },
{ id: 'unicorn', kind: 'emblem', name: 'Enhörningen', emoji: '🦄', price: 900 },
{ id: 'dragon', kind: 'emblem', name: 'Drakägget', emoji: '🐲', price: 2500, requires: { quizCorrect: 100 } },

/* Accessoar – det lilla som sitter i hörnet */
{ id: 'none', kind: 'accent', name: 'Ingen', emoji: '', price: 0 },
{ id: 'sparkle', kind: 'accent', name: 'Glitter', emoji: '✨', price: 100 },
{ id: 'bow', kind: 'accent', name: 'Rosetten', emoji: '🎀', price: 250 },
{ id: 'flower', kind: 'accent', name: 'Blomman', emoji: '🌸', price: 300 },
{ id: 'headphones', kind: 'accent', name: 'Hörlurarna', emoji: '🎧', price: 600 },
{ id: 'shades', kind: 'accent', name: 'Solglasögonen', emoji: '🕶️', price: 800 },
{ id: 'crown', kind: 'accent', name: 'Kronan', emoji: '👑', price: 1200 },
{ id: 'star', kind: 'accent', name: 'Stjärnan', emoji: '⭐', price: 1500, requires: { quizCorrect: 50 } },

/* Färg – ringen runt figuren */
{ id: 'mint', kind: 'color', name: 'Mint', emoji: '', price: 0 },
{ id: 'sunset', kind: 'color', name: 'Solnedgång', emoji: '', price: 150 },
{ id: 'ocean', kind: 'color', name: 'Havet', emoji: '', price: 150 },
{ id: 'candy', kind: 'color', name: 'Godis', emoji: '', price: 300 },
{ id: 'berry', kind: 'color', name: 'Blåbär', emoji: '', price: 400 },
{ id: 'galaxy', kind: 'color', name: 'Galaxen', emoji: '', price: 900 },
{ id: 'gold', kind: 'color', name: 'Guld', emoji: '', price: 2000, requires: { quizCorrect: 200 } },

/* Rummet – saker som står i din hörna */
{ id: 'balloon', kind: 'room', name: 'Ballongen', emoji: '🎈', price: 120 },
{ id: 'lamp', kind: 'room', name: 'Lampan', emoji: '💡', price: 150 },
{ id: 'plant', kind: 'room', name: 'Monstera', emoji: '🪴', price: 200 },
{ id: 'candle', kind: 'room', name: 'Ljuset', emoji: '🕯️', price: 250 },
{ id: 'teddy', kind: 'room', name: 'Nallen', emoji: '🧸', price: 350 },
{ id: 'art', kind: 'room', name: 'Tavlan', emoji: '🖼️', price: 400 },
{ id: 'books', kind: 'room', name: 'Bokhyllan', emoji: '📚', price: 500 },
{ id: 'mirror', kind: 'room', name: 'Spegeln', emoji: '🪞', price: 650 },
{ id: 'guitar', kind: 'room', name: 'Gitarren', emoji: '🎸', price: 700 },
{ id: 'sofa', kind: 'room', name: 'Soffan', emoji: '🛋️', price: 800 },
{ id: 'window', kind: 'room', name: 'Fönstret', emoji: '🪟', price: 900 },
{ id: 'cat', kind: 'room', name: 'Katten', emoji: '🐈', price: 1000 },
{ id: 'disco', kind: 'room', name: 'Discokulan', emoji: '🪩', price: 1800, requires: { quizCorrect: 150 } }
];

const ATELJE_ROOM_SLOTS = 8;
const ATELJE_DEFAULT_LOOK = { emblem: 'fox', accent: 'none', color: 'mint', room: [] };
const ATELJE_BY_ID = new Map(ATELJE_ITEMS.map((item) => [item.id, item]));

function ateljeOwned(player) {
  const list = player && Array.isArray(player.owned) ? player.owned : [];
  return list.filter((id) => ATELJE_BY_ID.has(String(id)));
}

/** Gratis saker ägs av alla, resten måste vara köpt. */
function ateljeOwns(player, id) {
  const item = ATELJE_BY_ID.get(String(id || ''));
  if (!item) return false;
  if (item.price === 0) return true;
  return ateljeOwned(player).includes(item.id);
}

/** Utseendet som spelaren faktiskt har rätt till – aldrig något hen inte äger. */
function ateljeLook(player) {
  const src = player && player.look && typeof player.look === 'object' ? player.look : {};
  const pick = (kind, value, fallback) => {
    const item = ATELJE_BY_ID.get(String(value || ''));
    return item && item.kind === kind && ateljeOwns(player, item.id) ? item.id : fallback;
  };
  const room = (Array.isArray(src.room) ? src.room : [])
    .map((id) => ATELJE_BY_ID.get(String(id || '')))
    .filter((item) => item && item.kind === 'room' && ateljeOwns(player, item.id))
    .map((item) => item.id)
    .slice(0, ATELJE_ROOM_SLOTS);
  return {
    emblem: pick('emblem', src.emblem, ATELJE_DEFAULT_LOOK.emblem),
    accent: pick('accent', src.accent, ATELJE_DEFAULT_LOOK.accent),
    color: pick('color', src.color, ATELJE_DEFAULT_LOOK.color),
    room
  };
}

/** Vissa saker kräver att man har pluggat – då syns hur många rätt som saknas. */
function ateljeLocked(player, item) {
  const need = item && item.requires ? Number(item.requires.quizCorrect) || 0 : 0;
  if (!need) return null;
  const have = Number(player && player.quizCorrect) || 0;
  return have >= need ? null : { quizCorrect: need, have };
}

function ateljeState(player) {
  return {
    look: ateljeLook(player),
    owned: ateljeOwned(player),
    balance: round2(player.balance),
    quizCorrect: Number(player.quizCorrect) || 0,
    roomSlots: ATELJE_ROOM_SLOTS,
    catalog: ATELJE_ITEMS,
    needAccount: accountBlocked(player)
  };
}

/* ------------------------------ gästkonton ------------------------------ */

/* Ett gästkonto är ett namnlöst konto som skapas automatiskt när någon
   öppnar appen första gången. Det duger bara till att skapa sitt riktiga
   konto med, så det kan städas bort. Vi hoppar över gäster som sitter i ett
   levande spelbord eller som varit aktiva de senaste minuterna – de kan vara
   mitt i kontoporten just nu – så att ingen blir utkastad. */
const GUEST_KEEP_MS = 2 * 60 * 1000;

function tableSeatIds() {
  const ids = new Set();
  const noteTable = (table) => {
    if (!table || typeof table !== 'object') return;
    (Array.isArray(table.seats) ? table.seats : []).forEach((seat) => {
      if (seat && seat.playerId) ids.add(seat.playerId);
    });
  };
  [db.revolverTables, db.finnsTables, db.inposterTables].forEach((tables) => {
    if (tables && typeof tables === 'object') Object.values(tables).forEach(noteTable);
  });
  return ids;
}

/* Vilka gästkonton som kan tas bort just nu, och hur många som sparas. */
function guestCleanupIds() {
  const busy = tableSeatIds();
  const ids = [];
  let kept = 0;
  Object.values(db.players).forEach((player) => {
    if (!player || player.pinHash) return;
    const active = now() - (Number(player.lastSeen) || 0) < GUEST_KEEP_MS;
    if (active || busy.has(player.id)) kept += 1;
    else ids.push(player.id);
  });
  return { ids, kept };
}

function purgeGuestAccounts({ dryRun = false } = {}) {
  const { ids, kept } = guestCleanupIds();
  if (dryRun) return { deleted: 0, wouldDelete: ids.length, kept, players: Object.keys(db.players).length };
  const gone = new Set(ids);
  ids.forEach((id) => delete db.players[id]);
  if (ids.length) {
    db.transactions = db.transactions.filter((t) => !gone.has(t.playerId));
    db.sportBets = db.sportBets.filter((b) => !gone.has(b.playerId));
    db.payouts.keys = db.payouts.keys.filter((k) => !gone.has(String(k).split(':')[0]));
    if (db.rouletteRig && typeof db.rouletteRig === 'object') ids.forEach((id) => delete db.rouletteRig[id]);
    markDirty();
  }
  return { deleted: ids.length, kept, players: Object.keys(db.players).length };
}


/* ------------------------------ Pokémon-kort ------------------------------ */

function pokemonCards(player) {
  if (!Array.isArray(player.pokemon)) player.pokemon = [];
  return player.pokemon;
}

function pokemonMarketList() {
  if (!Array.isArray(db.pokemonMarket)) db.pokemonMarket = [];
  return db.pokemonMarket;
}

/** Slumpar ovanlighet enligt POKEMON_ODDS. */
function rollRarity() {
  const roll = Math.random();
  if (roll < POKEMON_ODDS.legendary) return 'legendary';
  if (roll < POKEMON_ODDS.legendary + POKEMON_ODDS.rare) return 'rare';
  return 'common';
}

function randomPokemon(rarity) {
  const pool = POKEMON_DEX.filter((card) => card.rarity === rarity);
  return pool[Math.floor(Math.random() * pool.length)] || POKEMON_DEX[0];
}

function pokemonValue(rarity) {
  return round2(POKEMON_VALUES[rarity] || 0);
}

/** Ett nytt kort ur ett pack – id, namn, emoji, ovanlighet och tid. */
function newPokemonCard() {
  const rarity = rollRarity();
  const dex = randomPokemon(rarity);
  return { id: uid(6), name: dex.name, emoji: dex.emoji, rarity, at: now() };
}

function pokemonState(player) {
  return {
    balance: round2(player.balance),
    cards: pokemonCards(player),
    market: pokemonMarketList().map((listing) => ({ ...listing, mine: listing.sellerId === player.id })),
    packPrice: POKEMON_PACK_PRICE,
    values: POKEMON_VALUES,
    odds: POKEMON_ODDS,
    cardLimit: POKEMON_CARD_LIMIT,
    needAccount: accountBlocked(player)
  };
}

/** Samma grindar som de andra spelen: inloggad, inte avstängd, inte pausad. */
function pokemonGate(req, res) {
  const player = findPlayerByToken(req);
  if (!player) {
    json(res, 401, { error: 'Ingen giltig session' });
    return null;
  }
  if (player.banned) {
    json(res, 403, { error: 'Kontot är avstängt', banned: true });
    return null;
  }
  if (isPaused(player)) {
    json(res, 403, pausedBody(player));
    return null;
  }
  if (accountBlocked(player)) {
    json(res, 403, { error: ACCOUNT_REQUIRED, needAccount: true });
    return null;
  }
  return player;
}

const routes = {
  'GET /api/health': async (req, res) =>
    json(res, 200, { ok: true, players: Object.keys(db.players).length }),

  'GET /api/settings': async (req, res) =>
    json(res, 200, { settings: publicSettings(), version: settingsVersion() }),

  'POST /api/guest': async (req, res) => {
    const body = await readBody(req);
    const player = newPlayer(body.name || '');
    json(res, 200, { token: player.token, player: publicPlayer(player), settings: publicSettings() });
  },

  // Klienten rapporterar hur länge fliken varit synlig – det är skärmtiden.
  'POST /api/screen': async (req, res) => {
    const player = findPlayerByToken(req);
    if (!player) return json(res, 401, { error: 'Ingen giltig session' });
    const body = await readBody(req);
    const added = addScreenTime(player, body.seconds);
    if (added) markDirty();
    json(res, 200, { ok: true, added, ...screenStats(player) });
  },

  'GET /api/me': async (req, res) => {
    const player = findPlayerByToken(req);
    if (!player) return json(res, 401, { error: 'Ingen giltig session' });
    if (player.banned) return json(res, 403, { error: 'Kontot är avstängt', banned: true });
    /* Varje sidladdning frågar efter sessionen. Skrivs databasen då blir
       det en krock för varje spelare som öppnar appen – därför sparas
       senast-sedd bara med jämna mellanrum. */
    if (now() - (Number(player.lastSeen) || 0) > SEEN_SAVE_MS) {
      player.lastSeen = now();
      markDirty();
    }
    json(res, 200, { player: publicPlayer(player), settings: publicSettings(), version: settingsVersion() });
  },

  'POST /api/player/name': async (req, res) => {
    const player = findPlayerByToken(req);
    if (!player) return json(res, 401, { error: 'Ingen giltig session' });
    const body = await readBody(req);
    const name = cleanName(body.name);
    if (name.length < 2) return json(res, 400, { error: 'Namnet är för kort' });
    player.name = name;
    markDirty();
    json(res, 200, { player: publicPlayer(player) });
  },

  'POST /api/player/pin': async (req, res) => {
    const player = findPlayerByToken(req);
    if (!player) return json(res, 401, { error: 'Ingen giltig session' });
    const body = await readBody(req);
    const pin = String(body.pin || '');
    if (!/^\d{4}$/.test(pin)) return json(res, 400, { error: 'PIN måste vara fyra siffror' });
    player.salt = uid(8);
    player.pinHash = hashPin(pin, player.salt);
    markDirty();
    json(res, 200, { ok: true });
  },

  'POST /api/auth/login': async (req, res) => {
    const body = await readBody(req);
    const name = cleanName(body.name).toLowerCase();
    const pin = String(body.pin || '');
    const player = Object.values(db.players).find((p) => p.name.toLowerCase() === name && p.pinHash);
    if (!player) return json(res, 401, { error: 'Hittade inget konto med den koden' });
    if (player.banned) return json(res, 403, { error: 'Kontot är avstängt' });
    if (hashPin(pin, player.salt) !== player.pinHash) return json(res, 401, { error: 'Fel PIN-kod' });
    player.token = uid(16);
    player.lastSeen = now();
    markDirty();
    json(res, 200, { token: player.token, player: publicPlayer(player), settings: publicSettings() });
  },

  'POST /api/auth/register': async (req, res) => {
    const body = await readBody(req);
    const name = cleanName(body.name);
    const pin = String(body.pin || '');
    if (name.length < 2) return json(res, 400, { error: 'Namnet måste vara minst två tecken' });
    if (!/^\d{4}$/.test(pin)) return json(res, 400, { error: 'PIN-koden måste vara fyra siffror' });

    const current = findPlayerByToken(req);
    const taken = Object.values(db.players).find(
      (p) => p.name.toLowerCase() === name.toLowerCase() && (!current || p.id !== current.id)
    );
    if (taken) return json(res, 409, { error: 'Namnet är upptaget – välj ett annat' });

    let player = current;
    if (player && !player.pinHash) {
      // Uppgradera gästkontot så att saldo och framsteg hänger med.
      player.name = name;
    } else {
      player = newPlayer(name);
    }
    player.salt = uid(8);
    player.pinHash = hashPin(pin, player.salt);
    player.token = uid(16);
    player.lastSeen = now();
    logTransaction(player, 'konto', 'konto skapat', 0, player.balance);
    markDirty();
    json(res, 201, { token: player.token, player: publicPlayer(player), settings: publicSettings() });
  },

  'POST /api/auth/logout': async (req, res) => {
    const player = findPlayerByToken(req);
    if (player) {
      player.token = uid(16);
      markDirty();
    }
    json(res, 200, { ok: true });
  },

  'POST /api/bet': async (req, res) => {
    const player = findPlayerByToken(req);
    if (!player) return json(res, 401, { error: 'Ingen giltig session' });
    if (player.banned) return json(res, 403, { error: 'Kontot är avstängt' });
    if (isPaused(player)) return json(res, 403, pausedBody(player));
    if (accountBlocked(player)) {
      return json(res, 403, { error: ACCOUNT_REQUIRED, needAccount: true });
    }
    const body = await readBody(req);
    const amount = Math.round(Number(body.amount) || 0);
    const game = cleanGame(body.game);
    if (!(amount > 0)) return json(res, 400, { error: 'Ogiltig insats' });
    /* Hela saldot får satsas – taket är en biljard. */
    const stakeCap = Math.min(MAX_STAKE, Math.max(1000, Number(db.settings.maxBet) || MAX_STAKE));
    if (amount > stakeCap) {
      return json(res, 400, { error: 'Insatsen är för stor' });
    }
    if (amount > player.balance) return json(res, 400, { error: 'Du har inte tillräckligt med spelmynt' });
    player.balance = round2(player.balance - amount);
    player.wagered = round2((player.wagered || 0) + amount);
    player.rounds = (player.rounds || 0) + 1;
    bumpGame(player, game, 'bet', amount);
    logTransaction(player, 'insats', game, -amount, player.balance);

    /* Roulettens hemliga kontroll: en tvingad förlust gäller spelarens
       nästa snurr och plockas bort direkt så den bara slår en gång. */
    const rig = game === 'roulette' ? consumeRouletteRig(player, amount) : null;
    /* Kvittot är spelarens bevis på att insatsen är betald. Utan det
       betalar /api/credit inte ut något. */
    const ticket = antiIssueTicket(player, game, amount);
    markDirty();
    json(res, 200, { balance: player.balance, rig, ticket });
  },

  'POST /api/credit': async (req, res) => {
    const player = findPlayerByToken(req);
    if (!player) return json(res, 401, { error: 'Ingen giltig session' });
    if (player.banned) return json(res, 403, { error: 'Kontot är avstängt' });
    if (accountBlocked(player)) {
      return json(res, 403, { error: ACCOUNT_REQUIRED, needAccount: true });
    }
    const body = await readBody(req);
    const game = cleanGame(body.game);
    const wanted = Math.round(Number(body.amount) || 0);
    if (!Number.isFinite(wanted) || wanted <= 0) {
      return json(res, 200, { balance: player.balance, credited: 0, capped: false });
    }

    /* Plugget har en fast belöning per rätt svar och kräver inget kvitto. */
    if (game === 'quiz') {
      const amount = Math.min(wanted, QUIZ_CREDIT_MAX);
      player.balance = round2(player.balance + amount);
      player.won = round2((player.won || 0) + amount);
      player.quizCorrect =
        (player.quizCorrect || 0) + Math.max(1, Math.round(amount / Math.max(1, db.settings.quizReward)));
      bumpGame(player, game, 'win', amount);
      logTransaction(player, 'vinst', game, amount, player.balance);
      markDirty();
      return json(res, 200, { balance: player.balance, credited: amount, capped: amount < wanted });
    }

    /* Allt annat måste ha ett kvitto från en betald insats. Kvittot hittas
       på spelaren, inte på klientens ord – det senaste för samma spel duger,
       så en omladdning mitt i en giv inte klipper en ärlig vinst. */
    const ticket = antiFindTicket(player, body.ticket, game);
    if (!ticket) {
      antiFlag(player, 'utan kvitto', { game, claimed: wanted });
      return json(res, 409, {
        error: 'Vinsten kunde inte verifieras – insatsen saknas',
        flagged: true,
        credited: 0,
        balance: player.balance
      });
    }

    /* Taket är vad spelets egna odds kan ge för just den insatsen. */
    const allowed = Math.min(ticket.budget, antiMaxWin(game, ticket.amount));
    const amount = Math.min(wanted, allowed);
    if (wanted > allowed) {
      antiFlag(player, 'orimlig vinst', {
        game,
        claimed: wanted,
        allowed,
        stake: ticket.amount
      });
    }
    if (amount > 0) {
      antiSpendTicket(player, ticket, amount);
      player.balance = round2(player.balance + amount);
      player.won = round2((player.won || 0) + amount);
      bumpGame(player, game, 'win', amount);
      logTransaction(player, 'vinst', game, amount, player.balance);
    }
    markDirty();
    json(res, 200, { balance: player.balance, credited: amount, capped: amount < wanted, flagged: wanted > allowed });
  },

  /* Studie-loggen: varje svar i plugget hamnar här, så eleven kan gå
     tillbaka och se vad hen gjort. Kasinots logg är en egen lista. */
  'POST /api/study/log': async (req, res) => {
    const player = findPlayerByToken(req);
    if (!player) return json(res, 401, { error: 'Ingen giltig session' });
    if (accountBlocked(player)) {
      return json(res, 403, { error: ACCOUNT_REQUIRED, needAccount: true });
    }
    const body = await readBody(req);
    const subject = String(body.subject || '').slice(0, 20);
    const subjectKey = ['matte', 'engelska', 'svenska', 'geografi', 'utmaning'].includes(subject) ? subject : 'utmaning';
    const entry = {
      t: now(),
      subject: subjectKey,
      correct: body.correct !== false,
      coins: Math.max(0, Math.min(400, Math.round(Number(body.coins) || 0)))
    };
    player.studyLog = Array.isArray(player.studyLog) ? player.studyLog : [];
    player.studyLog.unshift(entry);
    player.studyLog = player.studyLog.slice(0, 120);
    markDirty();
    json(res, 200, { ok: true, entry, total: player.studyLog.length });
  },

  /* Spelarens egna loggar: studieloggen (plugget) och kasinologgen (mynten). */
  'GET /api/log': async (req, res) => {
    const player = findPlayerByToken(req);
    if (!player) return json(res, 401, { error: 'Ingen giltig session' });
    if (accountBlocked(player)) {
      return json(res, 403, { error: ACCOUNT_REQUIRED, needAccount: true });
    }
    const dayKey = (ts) => {
      try {
        return new Date(Number(ts) || 0).toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' });
      } catch (e) {
        return '';
      }
    };
    const today = dayKey(now());
    const study = Array.isArray(player.studyLog) ? player.studyLog.slice(0, 120) : [];
    const coins = Array.isArray(player.log) ? player.log.slice(0, 60) : [];
    const todayStudy = study.filter((e) => dayKey(e.t) === today);
    json(res, 200, {
      study,
      coins,
      balance: player.balance,
      quizCorrect: player.quizCorrect || 0,
      today: {
        answers: todayStudy.length,
        correct: todayStudy.filter((e) => e.correct).length,
        coins: round2(todayStudy.reduce((sum, e) => sum + (Number(e.coins) || 0), 0))
      }
    });
  },

  /* Topplistan: vem som har mest spelmynt. Alla spelare får se namn, saldo
     och spelstatistik – aldrig kontouppgifter som PIN eller token. */
  'GET /api/leaderboard': async (req, res, url) => {
    const player = findPlayerByToken(req);
    if (!player) return json(res, 401, { error: 'Ingen giltig session' });
    const wanted = String(url.searchParams.get('by') || 'balance');
    const by = ['balance', 'won', 'biggestWin'].includes(wanted) ? wanted : 'balance';
    const rows = Object.values(db.players).map((p) => ({
      id: p.id,
      name: p.name,
      balance: round2(p.balance || 0),
      won: round2(p.won || 0),
      wagered: round2(p.wagered || 0),
      rounds: p.rounds || 0,
      biggestWin: round2(p.biggestWin || 0),
      quizCorrect: p.quizCorrect || 0,
      isGuest: !p.pinHash,
      banned: !!p.banned,
      me: p.id === player.id
    }));
    const score = (row) => Number(row[by]) || 0;
    rows.sort(
      (a, b) =>
        score(b) - score(a) ||
        b.balance - a.balance ||
        String(a.name || '').localeCompare(String(b.name || ''), 'sv')
    );
    const myIndex = rows.findIndex((r) => r.me);
    const top = rows.slice(0, 50).map((row, i) => ({ ...row, rank: i + 1 }));
    json(res, 200, {
      by,
      total: rows.length,
      pool: round2(rows.reduce((sum, r) => sum + (r.balance || 0), 0)),
      players: top,
      me: myIndex >= 0
        ? { ...rows[myIndex], rank: myIndex + 1, inTop: myIndex < 50 }
        : null
    });
  },

  /* Diagnostik för fotbollskällorna: visar rå svarsform utan att läcka nycklar. */
  'GET /api/sport/debug': async (req, res, url) => {
    const key = String(url.searchParams.get('key') || '');
    if (key.toLowerCase() !== ADMIN_CODE.toLowerCase()) return json(res, 401, { error: 'Kräver kod' });
    const provider = String(url.searchParams.get('provider') || 'openligadb');
    const targets = {
      openligadb: 'https://api.openligadb.de/getmatchdata/bl1',
      openliga2: 'https://api.openligadb.de/getmatchdata/bl2',
      fotmob: 'https://www.fotmob.com/api/matches?date=' + new Date().toISOString().slice(0, 10).replace(/-/g, ''),
      espn: 'https://site.api.espn.com/apis/site/v2/sports/soccer/swe.1/scoreboard',
      thesportsdb: 'https://www.thesportsdb.com/api/v1/json/3/livescore.php?s=Soccer',
      openligaseason: 'https://api.openligadb.de/getmatchdata/bl1/' + new Date().getUTCFullYear(),
      sofascore: 'https://api.sofascore.com/api/v1/sport/football/events/live',
      scorebat: 'https://www.scorebat.com/video-api/v3/',
      footballorg: 'https://api.football-data.org/v4/matches',
      openligadfb: 'https://api.openligadb.de/getmatchdata/dfb',
      fotmob2: 'https://www.fotmob.com/api/data/matches?date=' + new Date().toISOString().slice(0, 10).replace(/-/g, ''),
      allorigins_espn: 'https://api.allorigins.win/raw?url=' + encodeURIComponent('https://site.api.espn.com/apis/site/v2/sports/soccer/swe.1/scoreboard'),
      codetabs_espn: 'https://api.codetabs.com/v1/proxy?quest=' + encodeURIComponent('https://site.api.espn.com/apis/site/v2/sports/soccer/swe.1/scoreboard'),
      allorigins_tsdb: 'https://api.allorigins.win/raw?url=' + encodeURIComponent('https://www.thesportsdb.com/api/v1/json/3/livescore.php?s=Soccer'),
      openfootball: 'https://raw.githubusercontent.com/openfootball/football.json/master/2026-27/en.1.json',
      fotmobsample: 'https://www.fotmob.com/api/data/matches?date=' + new Date().toISOString().slice(0, 10).replace(/-/g, ''),
      nhl_scoreboard: 'https://api-web.nhle.com/v1/scoreboard/now',
      nhl_schedule: 'https://api-web.nhle.com/v1/schedule/now',
      shl_ssgt: 'https://www.shl.se/api/sports-v2/latest-ssgt/qQ9-bb0bzEWUk',
      shl_today: 'https://www.shl.se/api/sports-v2/today-games',
      shl_next: 'https://www.shl.se/api/sports-v2/next-game-day',
      shl_games: 'https://www.shl.se/api/sports-v2/game-schedule',
      shl_today2: 'https://www.shl.se/api/sports-v2/today-games?seasonSeriesGameType=qa98unlbd6',
      shl_next2: 'https://www.shl.se/api/sports-v2/next-game-day?seasonSeriesGameType=qa98unlbd6'
    };
    const SHL_HEADERS = { 'x-s8y-instance-id': 'shl1_shl' };
    const target = targets[provider];
    if (!target) return json(res, 400, { error: 'Okänd provider', providers: Object.keys(targets) });
    const extraHeaders = provider.startsWith('shl_') ? SHL_HEADERS : {};
    try {
      const startedAt = now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const upstream = await fetch(target, {
        signal: controller.signal,
        headers: {
          accept: 'application/json',
          'user-agent': 'Mozilla/5.0 (compatible; GoldenSpade/1.0)',
          ...extraHeaders
        }
      });
      clearTimeout(timer);
      const text = await upstream.text();
      if (provider === 'fotmobsample') {
        let out = { parseError: null, leagues: 0, sample: null, leaguesMeta: [] };
        try {
          const parsed = JSON.parse(text);
          const leagues = Array.isArray(parsed.leagues) ? parsed.leagues : [];
          out.leagues = leagues.length;
          out.leaguesMeta = leagues.slice(0, 6).map((l) => ({ name: l.name, ccode: l.ccode, id: l.id, internalRank: l.internalRank, matches: (l.matches || []).length }));
          const withMatches = leagues.find((l) => (l.matches || []).length);
          if (withMatches) out.sample = JSON.stringify(withMatches.matches[0]).slice(0, 1600);
          const swedish = leagues.find((l) => l.ccode === 'SWE');
          if (swedish) out.swedish = { name: swedish.name, sample: JSON.stringify((swedish.matches || [])[0] || null).slice(0, 1200) };
        } catch (e) {
          out.parseError = String(e.message || e);
          out.head = text.slice(0, 200);
        }
        return json(res, 200, out);
      }
      let shape = 'text';
      let keys = null;
      let length = null;
      let sample = null;
      try {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) {
          shape = 'array';
          length = parsed.length;
          sample = parsed[0] ? Object.keys(parsed[0]).slice(0, 40) : null;
        } else if (parsed && typeof parsed === 'object') {
          shape = 'object';
          keys = Object.keys(parsed).slice(0, 20);
          const firstArray = Object.values(parsed).find((v) => Array.isArray(v));
          if (Array.isArray(firstArray)) {
            length = firstArray.length;
            sample = firstArray[0] ? Object.keys(firstArray[0]).slice(0, 40) : null;
          }
        }
      } catch (e) {
        shape = 'html/text';
      }
      json(res, 200, {
        provider,
        url: target,
        status: upstream.status,
        contentType: upstream.headers.get('content-type'),
        bytes: text.length,
        ms: now() - startedAt,
        shape,
        keys,
        length,
        sampleKeys: sample,
        head: text.slice(0, 900),
        firstItem: (() => {
          try {
            const parsed = JSON.parse(text);
            const arr = Array.isArray(parsed) ? parsed : Object.values(parsed).find((v) => Array.isArray(v));
            return arr && arr[0] ? JSON.stringify(arr[0]).slice(0, 1200) : null;
          } catch (e) {
            return null;
          }
        })()
      });
    } catch (err) {
      json(res, 200, { provider, url: target, error: String(err.message || err) });
    }
  },

  /* ------------------------- fotboll / live-odds ------------------------- */

  'GET /api/sport/matches': async (req, res, url) => {
    const kind = url && url.searchParams.get('sport') === 'hockey' ? 'hockey' : 'football';
    const { feeds } = await settleSports();
    const data = (feeds && feeds[kind]) || (await sportsFeed(kind));
    const limit = betLimit();
    const player = findPlayerByToken(req);
    json(res, 200, {
      sport: kind,
      source: data.source,
      updatedAt: data.updatedAt,
      error: data.error,
      apiKeySet: !!data.apiKeySet,
      enabled: !!db.settings.sportEnabled,
      markets: sports.marketsFor(kind).map((m) => ({ key: m.key, label: m.label, short: m.short })),
      limits: { ...limit, balance: player ? player.balance : 0 },
      tried: data.tried || [],
      matches: data.matches
    });
  },

  'GET /api/sport/bets': async (req, res) => {
    const player = findPlayerByToken(req);
    if (!player) return json(res, 401, { error: 'Ingen giltig session' });
    await settleSports();
    const mine = db.sportBets
      .filter((b) => b.playerId === player.id)
      .sort((a, b) => (b.placedAt || 0) - (a.placedAt || 0))
      .slice(0, 40)
      .map(publicBet);
    json(res, 200, {
      bets: mine,
      open: mine.filter((b) => b.status === 'open').length,
      balance: player.balance
    });
  },

  'POST /api/sport/bet': async (req, res) => {
    const player = findPlayerByToken(req);
    if (!player) return json(res, 401, { error: 'Ingen giltig session' });
    if (player.banned) return json(res, 403, { error: 'Kontot är avstängt' });
    if (isPaused(player)) return json(res, 403, pausedBody(player));
    if (accountBlocked(player)) {
      return json(res, 403, { error: ACCOUNT_REQUIRED, needAccount: true });
    }
    if (!db.settings.sportEnabled) return json(res, 403, { error: 'Sportspelen är stängda just nu' });
    if (db.settings.maintenance) return json(res, 403, { error: 'Spelhallen är i underhållsläge' });

    const body = await readBody(req);
    const kind = String(body.sport || '') === 'hockey' ? 'hockey' : 'football';
    const amount = Math.round(Number(body.amount) || 0);
    const matchId = String(body.matchId || '');
    const market = String(body.market || '');
    const selection = String(body.selection || '');
    const limit = betLimit();

    if (!(amount > 0)) return json(res, 400, { error: 'Ogiltig insats' });
    if (amount < limit.min) return json(res, 400, { error: 'Minsta insats är ' + limit.min + ' kr' });
    if (amount > limit.max) return json(res, 400, { error: 'Högsta insats för sportspel är ' + limit.max + ' kr' });
    if (amount > player.balance) return json(res, 400, { error: 'Du har inte tillräckligt med spelmynt' });

    const feed = await sportsFeed(kind);
    const match = feed.matches.find((m) => m.id === matchId) || rememberedMatch(matchId);
    if (!match) return json(res, 404, { error: 'Matchen finns inte längre' });
    if (match.status === 'finished') return json(res, 400, { error: 'Matchen är redan slut' });

    const marketData = match.markets.find((m) => m.key === market);
    const pick = marketData && marketData.selections.find((s) => s.key === selection);
    if (!pick) return json(res, 400, { error: 'Ogiltigt spel' });

    const odds = round2(pick.odds);
    const bet = {
      id: uid(8),
      playerId: player.id,
      playerName: player.name,
      matchId,
      sport: kind,
      matchLabel: match.home + ' – ' + match.away,
      league: match.league || '',
      market,
      marketLabel: marketData.label,
      selection,
      selectionLabel: pick.long || pick.label,
      stake: amount,
      odds,
      luck: playerLuck(player, db.settings),
      homeScoreAtBet: match.homeScore || 0,
      awayScoreAtBet: match.awayScore || 0,
      minuteAtBet: match.minute || 0,
      status: 'open',
      placedAt: now(),
      settledAt: null,
      payout: 0,
      result: null
    };

    player.balance = round2(player.balance - amount);
    player.wagered = round2((player.wagered || 0) + amount);
    player.rounds = (player.rounds || 0) + 1;
    bumpGame(player, 'sport', 'bet', amount);
    logTransaction(player, 'insats', 'sport', -amount, player.balance);
    db.sportBets.unshift(bet);
    db.sportBets = db.sportBets.slice(0, 600);
    markDirty();
    json(res, 200, { bet: publicBet(bet), balance: player.balance });
  },

  'GET /api/admin/sport': async (req, res) => {
    if (!adminFromRequest(req)) return json(res, 401, { error: 'Kräver admin' });
    let feed = null;
    let hockeyFeed = null;
    try {
      const settledFeeds = (await settleSports()).feeds || {};
      feed = settledFeeds.football || (await sportsFeed('football'));
      hockeyFeed = settledFeeds.hockey || (await sportsFeed('hockey'));
    } catch (err) {
      feed = { source: 'demo', error: String(err.message || err), apiKeySet: false, matches: [] };
    }
    const open = db.sportBets.filter((b) => b.status === 'open').map(publicBet);
    const settled = db.sportBets
      .filter((b) => b.status !== 'open')
      .sort((a, b) => (b.settledAt || 0) - (a.settledAt || 0));
    const totals = settled.reduce(
      (acc, b) => {
        acc.stake += b.stake;
        if (b.status === 'won') {
          acc.payout += b.payout || 0;
          acc.won += 1;
        } else if (b.status === 'lost') acc.lost += 1;
        else acc.void += 1;
        return acc;
      },
      { stake: 0, payout: 0, won: 0, lost: 0, void: 0 }
    );
    json(res, 200, {
      settings: {
        enabled: !!db.settings.sportEnabled,
        margin: Number(db.settings.sportMargin) || 0,
        maxStake: betLimit().max,
        apiKeySet: !!db.settings.sportsApiKey,
        source: db.settings.sportsSource || 'auto',
        sources: sports.SOURCES,
        hockeySources: sports.HOCKEY_SOURCES
      },
      hockeyFeed: hockeyFeed
        ? {
            source: hockeyFeed.source,
            error: hockeyFeed.error || null,
            updatedAt: hockeyFeed.updatedAt || null,
            matches: (hockeyFeed.matches || []).length,
            live: (hockeyFeed.matches || []).filter((m) => m.live).length,
            tried: hockeyFeed.tried || []
          }
        : null,
      feed: {
        source: feed.source,
        error: feed.error || null,
        apiKeySet: !!feed.apiKeySet,
        updatedAt: feed.updatedAt || null,
        matches: (feed.matches || []).length,
        live: (feed.matches || []).filter((m) => m.live).length,
        tried: feed.tried || []
      },
      open: open.slice(0, 60),
      settled: settled.slice(0, 60).map(publicBet),
      totals: { ...totals, openStake: open.reduce((a, b) => a + b.stake, 0), openCount: open.length }
    });
  },

  'POST /api/admin/sport': async (req, res) => {
    if (!adminFromRequest(req)) return json(res, 401, { error: 'Kräver admin' });
    const body = await readBody(req);
    if (body.enabled !== undefined) db.settings.sportEnabled = !!body.enabled;
    if (body.margin !== undefined) {
      const v = Number(body.margin);
      if (Number.isFinite(v)) db.settings.sportMargin = Math.min(20, Math.max(0, v));
    }
    if (body.maxStake !== undefined) {
      const v = Number(body.maxStake);
      if (Number.isFinite(v)) db.settings.sportMaxStake = Math.min(MAX_STAKE, Math.max(10, Math.round(v)));
    }
    if (body.source !== undefined) {
      const src = String(body.source || 'auto');
      if (sports.SOURCES.includes(src)) db.settings.sportsSource = src;
      sports.resetCache();
    }
    if (body.apiKey !== undefined) {
      db.settings.sportsApiKey = String(body.apiKey || '').trim().slice(0, 120);
      sports.resetCache();
    }
    markDirty();
    json(res, 200, {
      settings: {
        enabled: !!db.settings.sportEnabled,
        margin: Number(db.settings.sportMargin) || 0,
        maxStake: betLimit().max,
        apiKeySet: !!db.settings.sportsApiKey,
        source: db.settings.sportsSource || 'auto',
        sources: sports.SOURCES
      }
    });
  },

  'POST /api/bonus': async (req, res) => {
    const player = findPlayerByToken(req);
    if (!player) return json(res, 401, { error: 'Ingen giltig session' });
    if (accountBlocked(player)) {
      return json(res, 403, { error: ACCOUNT_REQUIRED, needAccount: true });
    }
    const bonus = Math.round(Number(db.settings.dailyBonus) || 500);
    const wait = 6 * 60 * 60 * 1000;
    if (player.lastBonus && now() - player.lastBonus < wait) {
      return json(res, 429, {
        error: 'Bonusen är redan hämtad',
        nextIn: player.lastBonus + wait - now()
      });
    }
    player.lastBonus = now();
    player.balance = round2(player.balance + bonus);
    logTransaction(player, 'bonus', 'daglig bonus', bonus, player.balance);
    markDirty();
    json(res, 200, { balance: player.balance, bonus });
  },

  'POST /api/admin/login': async (req, res) => {
    const body = await readBody(req);
    const code = String(body.code || '').trim();
    if (code.toLowerCase() !== ADMIN_CODE.toLowerCase()) return json(res, 401, { error: 'Fel kod' });
    json(res, 200, { adminToken: issueAdminToken(), name: 'Casinochef' });
  },

  'GET /api/admin/overview': async (req, res) => {
    if (!adminFromRequest(req)) return json(res, 401, { error: 'Kräver admin' });
    const players = Object.values(db.players)
      .sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0))
      .map(publicPlayer);
    const totals = players.reduce(
      (acc, p) => {
        acc.wagered += p.wagered;
        acc.won += p.won;
        acc.balance += p.balance;
        acc.rounds += p.rounds;
        if (now() - (p.lastSeen || 0) < 24 * 60 * 60 * 1000) acc.active24h += 1;
        acc.screenToday += p.screenToday || 0;
        acc.screen7d += p.screen7d || 0;
        acc.screenTime += p.screenTime || 0;
        acc.screenVisits += p.screenVisits || 0;
        return acc;
      },
      {
        wagered: 0,
        won: 0,
        balance: 0,
        rounds: 0,
        active24h: 0,
        screenToday: 0,
        screen7d: 0,
        screenTime: 0,
        screenVisits: 0
      }
    );
    const gameTotals = {};
    players.forEach((p) => {
      Object.entries(p.gameStats || {}).forEach(([game, stat]) => {
        const row = (gameTotals[game] = gameTotals[game] || { wagered: 0, won: 0, rounds: 0, best: 0 });
        row.wagered = round2(row.wagered + (stat.wagered || 0));
        row.won = round2(row.won + (stat.won || 0));
        row.rounds += stat.rounds || 0;
        if ((stat.best || 0) > row.best) row.best = stat.best;
      });
    });
    const sportOpen = db.sportBets.filter((b) => b.status === 'open');
    json(res, 200, {
      players,
      totals,
      gameTotals,
      sport: {
        openBets: sportOpen.length,
        openStake: round2(sportOpen.reduce((a, b) => a + (b.stake || 0), 0)),
        enabled: !!db.settings.sportEnabled,
        apiKeySet: !!db.settings.sportsApiKey
      },
      settings: publicSettings(),
      transactions: db.transactions.slice(0, 200),
      broadcast: db.broadcast || '',
      gifts: db.gifts.slice(0, 10),
      storage: 'cloud'
    });
  },

  'POST /api/admin/player': async (req, res) => {
    if (!adminFromRequest(req)) return json(res, 401, { error: 'Kräver admin' });
    const body = await readBody(req);
    const player = db.players[body.id];
    if (!player) return json(res, 404, { error: 'Spelaren finns inte' });
    const action = String(body.action || '');
    if (action === 'setBalance') {
      const value = Math.max(0, Math.min(CREDIT_MAX, Math.round(Number(body.value) || 0)));
      const diff = round2(value - player.balance);
      player.balance = value;
      logTransaction(player, 'admin', 'saldo ändrat', diff, player.balance);
    } else if (action === 'add') {
      const value = Math.round(Number(body.value) || 0);
      player.balance = Math.max(0, round2(player.balance + value));
      logTransaction(player, 'admin', 'saldo ändrat', value, player.balance);
    } else if (action === 'admin') {
      /* Admin helt och hållet: kontot öppnar panelen utan kod. */
      player.admin = !!body.value;
      player.adminSince = player.admin ? Number(player.adminSince) || now() : 0;
      logTransaction(player, 'admin', player.admin ? 'blev admin' : 'admin borttaget', 0, player.balance);
    } else if (action === 'ban') {
      player.banned = !!body.value;
      logTransaction(player, 'admin', player.banned ? 'avstängd' : 'återaktiverad', 0, player.balance);
    } else if (action === 'pause') {
      /* 0 = släpp pausen, positiva tal = minuter, -1 = tills vidare. */
      const minutes = Math.round(Number(body.value));
      if (!Number.isFinite(minutes) || minutes < -1) {
        return json(res, 400, { error: 'Ogiltig paustid' });
      }
      if (minutes === 0) {
        player.paused = false;
        player.pausedUntil = 0;
        logTransaction(player, 'admin', 'paus släppt', 0, player.balance);
      } else {
        player.paused = true;
        player.pausedAt = now();
        player.pausedUntil = minutes > 0 ? now() + Math.min(minutes, 60 * 24 * 30) * 60000 : 0;
        logTransaction(player, 'admin', 'pausad', 0, player.balance);
      }
    } else if (action === 'reset') {
      player.balance = Number(db.settings.startBalance) || DEFAULT_SETTINGS.startBalance;
      player.wagered = 0;
      player.won = 0;
      player.rounds = 0;
      logTransaction(player, 'admin', 'nollställd', 0, player.balance);
    } else if (action === 'resetScreen') {
      player.screenTime = 0;
      player.screenDays = {};
      player.screenVisits = 0;
      player.screenLast = 0;
      logTransaction(player, 'admin', 'skärmtid nollställd', 0, player.balance);
    } else if (action === 'pin') {
      /* Ny PIN-kod av admin. Saltet byts samtidigt, så den gamla koden
         slutar gälla direkt. Sessionen rörs inte – spelaren är inloggad
         tills hen loggar ut, men nya inloggningar kräver den nya koden. */
      const pin = String(body.value == null ? '' : body.value).trim();
      if (!/^\d{4}$/.test(pin)) return json(res, 400, { error: 'PIN-koden måste vara fyra siffror' });
      player.salt = uid(8);
      player.pinHash = hashPin(pin, player.salt);
      logTransaction(player, 'admin', 'PIN-kod ändrad', 0, player.balance);
    } else if (action === 'delete') {
      delete db.players[player.id];
      db.sportBets = db.sportBets.filter((b) => b.playerId !== player.id);
      markDirty();
      return json(res, 200, { ok: true, deleted: true });
    } else {
      return json(res, 400, { error: 'Okänd åtgärd' });
    }
    markDirty();
    json(res, 200, { player: publicPlayer(player) });
  },

  /* Städar bort alla gästkonton (spelare utan PIN-kod). Med dryRun: true
     rapporteras bara hur många som skulle försvinna. */
  'POST /api/admin/guests/delete': async (req, res) => {
    if (!adminFromRequest(req)) return json(res, 401, { error: 'Kräver admin' });
    const body = await readBody(req);
    const preview = !!body.dryRun;
    json(res, 200, { ok: true, preview, ...purgeGuestAccounts({ dryRun: preview }) });
  },

  'POST /api/admin/settings': async (req, res) => {
    if (!adminFromRequest(req)) return json(res, 401, { error: 'Kräver admin' });
    const body = await readBody(req);
    const incoming = body.settings || {};
    const next = { ...db.settings };
    const num = (key, min, max) => {
      if (incoming[key] === undefined) return;
      const v = Number(incoming[key]);
      if (Number.isFinite(v)) next[key] = Math.min(max, Math.max(min, v));
    };
    num('minBet', 1, 1000);
    num('maxBet', 10, MAX_STAKE);
    num('startBalance', 0, 1000000);
    num('blackjackPayout', 1, 2);
    num('slotLuck', 0.1, 3);
    num('videoPokerLuck', 0.1, 3);
    num('scratchLuck', 0.1, 3);
    num('rouletteLuck', 0.1, 3);
    num('quizReward', 1, 200);
    num('dailyBonus', 0, 10000);
    num('sportMargin', 0, 20);
    num('sportMaxStake', 10, MAX_STAKE);
    if (incoming.dealerHitsSoft17 !== undefined) next.dealerHitsSoft17 = !!incoming.dealerHitsSoft17;
    if (incoming.mercifulDealer !== undefined) next.mercifulDealer = !!incoming.mercifulDealer;
    if (incoming.doubleAfterSplit !== undefined) next.doubleAfterSplit = !!incoming.doubleAfterSplit;
    if (incoming.maintenance !== undefined) next.maintenance = !!incoming.maintenance;
    if (incoming.sportEnabled !== undefined) next.sportEnabled = !!incoming.sportEnabled;
    if (incoming.rubberBand !== undefined) next.rubberBand = !!incoming.rubberBand;
    if (next.maxBet < next.minBet) next.maxBet = next.minBet;
    db.settings = next;
    markDirty();
    json(res, 200, { settings: publicSettings(), version: settingsVersion() });
  },

  /* Utbetalning till spelare som fick mindre betalt än de skulle innan
     vinsttaket togs bort. Förhandsgranskning först, sedan en bekräftad
     utbetalning som loggas och bara kan göras en gång per vinst. */
  'GET /api/admin/compensation': async (req, res, url) => {
    if (!adminFromRequest(req)) return json(res, 401, { error: 'Kräver admin' });
    const preview = compensationPreview(url.searchParams.get('perWin'), url.searchParams.get('playerId'));
    json(res, 200, { ...preview, runs: db.payouts.runs.slice(0, 5) });
  },

  'POST /api/admin/compensation': async (req, res) => {
    if (!adminFromRequest(req)) return json(res, 401, { error: 'Kräver admin' });
    const body = await readBody(req);
    const onlyPlayerId = body.playerId ? String(body.playerId) : null;
    const preview = compensationPreview(body.perWin, onlyPlayerId);

    if (!preview.playerCount) {
      return json(res, 200, {
        ok: false,
        reason: 'Inga klippta vinster kvar att betala ut',
        ...preview
      });
    }
    if (body.confirm !== true) {
      return json(res, 400, { error: 'Bekräfta utbetalningen först', ...preview });
    }

    const paidPlayers = [];
    preview.players.forEach((row) => {
      const player = db.players[row.id];
      if (!player) return;
      player.balance = round2(player.balance + row.owed);
      logTransaction(player, 'utbetalning', 'kompensation', row.owed, player.balance);
      row.wins.forEach((win) => db.payouts.keys.push(win.key));
      paidPlayers.push({
        id: row.id,
        name: player.name,
        amount: row.owed,
        wins: row.winCount,
        balance: player.balance
      });
    });
    db.payouts.keys = db.payouts.keys.slice(-4000);
    const run = {
      at: now(),
      perWin: preview.perWin,
      total: preview.total,
      players: paidPlayers.length,
      winCount: preview.winCount
    };
    db.payouts.runs.unshift(run);
    db.payouts.runs = db.payouts.runs.slice(0, 50);
    markDirty();
    json(res, 200, { ok: true, run, players: paidPlayers, ...preview });
  },

  /* Anti-fusket: vilka försök som stoppats och vilka spelare de gäller. */
  'GET /api/admin/anticheat': async (req, res) => {
    if (!adminFromRequest(req)) return json(res, 401, { error: 'Kräver admin' });
    json(res, 200, { ok: true, ...antiReport() });
  },

  'POST /api/admin/anticheat': async (req, res) => {
    if (!adminFromRequest(req)) return json(res, 401, { error: 'Kräver admin' });
    const body = await readBody(req);
    const state = antiState();
    if (body.action === 'clear') {
      /* Rensar en spelare, eller hela listan om inget id skickas. */
      const playerId = body.playerId ? String(body.playerId) : '';
      state.flags = playerId ? state.flags.filter((flag) => flag.playerId !== playerId) : [];
      markDirty();
      return json(res, 200, { ok: true, ...antiReport() });
    }
    json(res, 400, { error: 'Okänd åtgärd' });
  },

  'POST /api/admin/broadcast': async (req, res) => {
    if (!adminFromRequest(req)) return json(res, 401, { error: 'Kräver admin' });
    const body = await readBody(req);
    db.broadcast = String(body.message || '').slice(0, 240);
    markDirty();
    json(res, 200, { broadcast: db.broadcast });
  },

  /* Gratis gåva till alla konton. Utan confirm svarar rutten bara med en
     förhandsvisning, så inget delas ut av misstag. */
  'POST /api/admin/gift': async (req, res) => {
    if (!adminFromRequest(req)) return json(res, 401, { error: 'Kräver admin' });
    const body = await readBody(req);
    const amount = Math.round(Number(body.amount) || 0);
    if (!(amount > 0)) return json(res, 400, { error: 'Ange ett belopp' });
    if (amount > CREDIT_MAX) return json(res, 400, { error: 'Beloppet är för stort' });
    const message = String(body.message || '').trim().slice(0, 240);
    const players = Object.values(db.players);
    if (!body.confirm) {
      return json(res, 200, {
        ok: false,
        preview: true,
        players: players.length,
        amount,
        total: round2(amount * players.length),
        message
      });
    }
    players.forEach((player) => {
      player.balance = round2((Number(player.balance) || 0) + amount);
      logTransaction(player, 'gåva', 'gåva till alla', amount, player.balance);
    });
    if (message) db.broadcast = message;
    const gift = { at: now(), amount, players: players.length, total: round2(amount * players.length), message };
    db.gifts.unshift(gift);
    db.gifts = db.gifts.slice(0, 20);
    markDirty();
    json(res, 200, { ok: true, gift, broadcast: db.broadcast });
  },

  /* Roulettens kontrollpanel. Kräver den hemliga koden (eller admin) och
     rör bara roulette – inga andra spel och inga saldon. */
  'GET /api/roulette/control': async (req, res) => {
    if (!rouletteController(req)) return json(res, 401, { error: 'Kräver kod' });
    const players = Object.values(db.players)
      .map((p) => {
        const stat = (p.gameStats && p.gameStats.roulette) || {};
        const pending = activeRig(p.id);
        const lastSeen = p.lastSeen || 0;
        return {
          id: p.id,
          name: p.name,
          balance: p.balance,
          isGuest: !p.pinHash,
          lastSeen,
          online: lastSeen > 0 && now() - lastSeen <= ONLINE_MS,
          seenAgo: lastSeen > 0 ? Math.max(0, Math.round((now() - lastSeen) / 1000)) : null,
          rounds: stat.rounds || 0,
          won: stat.won || 0,
          rig: pending ? pending.mode : null
        };
      })
      .filter((p) => p.online || p.rig)
      .sort((a, b) => Number(b.online) - Number(a.online) || b.lastSeen - a.lastSeen)
      .slice(0, 200);
    json(res, 200, {
      ok: true,
      players,
      online: players.filter((p) => p.online).length,
      rigged: players.filter((p) => p.rig).length,
      log: rouletteRigLog().slice(0, 12),
      ttlMinutes: Math.round(RIG_TTL_MS / 60000),
      onlineMinutes: Math.round(ONLINE_MS / 60000)
    });
  },

  'POST /api/roulette/control': async (req, res) => {
    const body = await readBody(req);
    const controller = rouletteController(req, body);
    if (!controller) return json(res, 401, { error: 'Kräver kod' });
    const action = String(body.action || 'lose');

    if (action === 'offAll') {
      db.rouletteRig = {};
      markDirty();
      return json(res, 200, { ok: true, mode: null, playerId: null });
    }

    const player = db.players[body.playerId];
    if (!player) return json(res, 404, { error: 'Spelaren finns inte' });

    if (action === 'off') {
      delete rouletteRigMap()[player.id];
      markDirty();
      return json(res, 200, { ok: true, mode: null, playerId: player.id, name: player.name });
    }

    if (action !== 'lose' && action !== 'loseAlways') {
      return json(res, 400, { error: 'Okänd åtgärd' });
    }

    /* Bara spelare som är online just nu kan tvingas förlora. */
    if (!(player.lastSeen > 0) || now() - player.lastSeen > ONLINE_MS) {
      return json(res, 409, {
        error: player.name + ' är inte online just nu',
        offline: true
      });
    }

    rouletteRigMap()[player.id] = { mode: action, at: now(), by: controller.by, used: 0 };
    markDirty();
    json(res, 200, {
      ok: true,
      mode: action,
      playerId: player.id,
      name: player.name,
      balance: player.balance,
      ttlMinutes: Math.round(RIG_TTL_MS / 60000)
    });
  },

  /* ------------------------ rysk roulette mot varandra ------------------------ */

  /* Listan över bord man kan gå med i, plus vilket bord man redan sitter vid. */
  'GET /api/revolver/tables': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    rvbSweep();
    const limits = rvbLimits();
    const active = rvbActiveTableOf(player);
    const tables = Object.values(rvbTables())
      .filter((t) => t && t.phase !== 'done' && rvbAliveSeats(t).length > 0)
      .map((t) => ({
        id: t.id,
        ante: round2(t.ante),
        pot: round2(t.pot || 0),
        hostName: t.hostName,
        phase: t.phase,
        seats: (t.seats || []).filter((s) => !s.left).length,
        maxSeats: RVB.MAX_SEATS,
        createdAt: Number(t.createdAt) || 0,
        isHost: t.hostId === player.id,
        joined: (t.seats || []).some((s) => s.playerId === player.id && !s.left)
      }))
      .sort((a, b) => (a.phase === 'lobby' ? 0 : 1) - (b.phase === 'lobby' ? 0 : 1) || b.createdAt - a.createdAt)
      .slice(0, 20);
    json(res, 200, {
      ok: true,
      tables,
      mine: active ? active.id : null,
      playerId: player.id,
      min: limits.min,
      max: limits.max,
      maxSeats: RVB.MAX_SEATS,
      minSeats: RVB.MIN_SEATS,
      ante: active ? round2(active.ante) : Math.max(limits.min, Math.min(100, limits.max))
    });
  },

  'POST /api/revolver/table': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    rvbSweep();
    const limits = rvbLimits();
    const ante = Math.round(Number(body.ante) || 0);
    if (!(ante > 0)) return json(res, 400, { error: 'Välj en insats först' });
    if (ante < limits.min || ante > limits.max) {
      return json(res, 400, { error: `Insatsen måste vara mellan ${limits.min} och ${limits.max} kr` });
    }
    if (ante > player.balance) {
      return json(res, 400, { error: 'Du har inte tillräckligt med spelmynt' });
    }
    const already = rvbActiveTableOf(player);
    if (already) {
      return json(res, 409, {
        error: 'Du sitter redan vid ett bord',
        tableId: already.id,
        table: rvbPublic(already, player)
      });
    }

    const table = {
      id: uid(4),
      ante,
      pot: 0,
      phase: 'lobby',
      hostId: player.id,
      hostName: player.name,
      seats: [],
      turn: -1,
      bullet: rvbChamber(),
      cycle: 0,
      cyclePulls: 0,
      pulls: 0,
      bangs: 0,
      autoAt: 0,
      log: [],
      lastPull: null,
      winner: null,
      prize: 0,
      createdAt: now(),
      updatedAt: now()
    };
    table.seats.push({ playerId: player.id, name: player.name, alive: true, left: false, joinedAt: now() });
    rvbTakeAnte(player, ante, table);
    rvbLog(table, 'join', `🔫 ${player.name} öppnade bordet med ${Math.round(ante)} kr i insats.`);
    rvbTables()[table.id] = table;
    markDirty();
    json(res, 200, { ok: true, table: rvbPublic(table, player), balance: player.balance });
  },

  'POST /api/revolver/join': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    rvbSweep();
    const table = rvbTable(body.id);
    if (!table) return json(res, 404, { error: 'Bordet finns inte längre' });

    const seat = rvbSeatOf(table, player.id);
    if (seat && !seat.left) return json(res, 200, { ok: true, table: rvbPublic(table, player), balance: player.balance });
    if (table.phase !== 'lobby') return json(res, 409, { error: 'Matchen har redan börjat – vänta på nästa bord' });
    if ((table.seats || []).filter((s) => !s.left).length >= RVB.MAX_SEATS) {
      return json(res, 409, { error: 'Bordet är fullt' });
    }
    if (table.ante > player.balance) return json(res, 400, { error: 'Du har inte tillräckligt med spelmynt' });

    const other = rvbActiveTableOf(player);
    if (other && other.id !== table.id) {
      return json(res, 409, { error: 'Du sitter redan vid ett annat bord', tableId: other.id });
    }

    if (seat) {
      // Har spelaren lämnat bordet tidigare får hen en ny plats.
      seat.left = false;
      seat.alive = true;
      seat.joinedAt = now();
    } else {
      table.seats.push({ playerId: player.id, name: player.name, alive: true, left: false, joinedAt: now() });
    }
    rvbTakeAnte(player, table.ante, table);
    rvbLog(table, 'join', `➕ ${player.name} gick med – kassan är ${Math.round(table.pot)} kr.`);
    rvbTouch(table);
    json(res, 200, { ok: true, table: rvbPublic(table, player), balance: player.balance });
  },

  'POST /api/revolver/leave': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    const table = rvbTable(body.id);
    if (!table) return json(res, 404, { error: 'Bordet finns inte längre' });
    const seat = rvbSeatOf(table, player.id);
    if (!seat || seat.left) return json(res, 200, { ok: true, left: true, balance: player.balance });

    seat.left = true;
    let refunded = 0;

    if (table.phase === 'lobby') {
      /* Före start kostar det ingenting att lämna – insatsen betalas tillbaka. */
      refunded = rvbRefund(player, table.ante);
      table.pot = round2(Math.max(0, (table.pot || 0) - table.ante));
      seat.alive = false;
      rvbLog(table, 'leave', `${player.name} lämnade bordet och fick tillbaka sin insats.`);
      if (!(table.seats || []).some((s) => !s.left)) {
        table.phase = 'done';
        table.finishedAt = now();
        table.prize = 0;
        table.winner = null;
        table.pot = 0;
      } else if (table.hostId === player.id) {
        const next = (table.seats || []).find((s) => !s.left);
        if (next) {
          table.hostId = next.playerId;
          table.hostName = next.name;
        }
      }
    } else if (table.phase === 'playing') {
      /* Mitt i matchen är det här att ge upp – insatsen ligger redan i kassan. */
      seat.alive = false;
      seat.outAt = now();
      rvbLog(table, 'leave', `🚪 ${player.name} lämnade matchen.`);
      const left = rvbAliveSeats(table);
      if (left.length <= 1) {
        rvbFinish(table, left[0] || null);
      } else if (Number(table.turn) === (table.seats || []).indexOf(seat)) {
        table.turn = rvbNextAlive(table, (table.seats || []).indexOf(seat));
        table.autoAt = now() + RVB.TURN_MS;
      }
    }

    rvbTouch(table);
    json(res, 200, {
      ok: true,
      left: true,
      refunded,
      balance: player.balance,
      table: rvbPublic(table, player)
    });
  },

  'POST /api/revolver/start': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    rvbSweep();
    const table = rvbTable(body.id);
    if (!table) return json(res, 404, { error: 'Bordet finns inte längre' });
    if (table.hostId !== player.id) return json(res, 403, { error: 'Bara den som öppnade bordet kan starta' });
    if (table.phase !== 'lobby') return json(res, 409, { error: 'Matchen är redan igång' });
    const seats = (table.seats || []).filter((s) => !s.left);
    if (seats.length < RVB.MIN_SEATS) {
      return json(res, 400, { error: `Minst ${RVB.MIN_SEATS} spelare behövs – bjud in någon mer` });
    }

    seats.forEach((s) => {
      s.alive = true;
      delete s.outAt;
    });
    table.phase = 'playing';
    table.pot = round2(table.ante * seats.length);
    table.bullet = rvbChamber();
    table.cycle = 0;
    table.cyclePulls = 0;
    table.pulls = 0;
    table.bangs = 0;
    table.lastPull = null;
    table.winner = null;
    table.prize = 0;
    table.autoAt = now() + RVB.TURN_MS;
    /* Slumpad startplats så att samma spelare inte alltid börjar. */
    table.turn = crypto.randomInt(0, table.seats.length);
    if (!table.seats[table.turn] || table.seats[table.turn].left) {
      table.turn = rvbNextAlive(table, table.turn);
    }
    rvbLog(
      table,
      'start',
      `🎬 Matchen börjar: ${seats.length} spelare och ${Math.round(table.pot)} kr i kassan. ${table.seats[table.turn].name} börjar.`
    );
    rvbTouch(table);
    json(res, 200, { ok: true, table: rvbPublic(table, player), balance: player.balance });
  },

  'GET /api/revolver/table': async (req, res, url) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    rvbSweep();
    const table = rvbTable(url.searchParams.get('id'));
    if (!table) return json(res, 404, { error: 'Bordet finns inte längre' });
    rvbAutoAdvance(table);
    json(res, 200, {
      ok: true,
      table: rvbPublic(table, player),
      balance: player.balance,
      playerId: player.id
    });
  },

  'POST /api/revolver/pull': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    const table = rvbTable(body.id);
    if (!table) return json(res, 404, { error: 'Bordet finns inte längre' });
    if (table.phase !== 'playing') return json(res, 409, { error: 'Matchen är inte igång' });
    rvbAutoAdvance(table);
    if (table.phase !== 'playing') {
      return json(res, 200, { ok: true, table: rvbPublic(table, player), balance: player.balance });
    }

    const seatIndex = (table.seats || []).findIndex((s) => s.playerId === player.id && !s.left);
    if (seatIndex < 0) return json(res, 403, { error: 'Du sitter inte vid bordet' });
    if (!table.seats[seatIndex].alive) return json(res, 409, { error: 'Du är redan ute ur matchen' });
    if (Number(table.turn) !== seatIndex) {
      return json(res, 409, { error: 'Det är inte din tur – vänta på ' + (table.seats[Number(table.turn)] || {}).name });
    }

    const result = rvbPull(table, seatIndex);
    if (result.error) return json(res, 409, { error: result.error });
    json(res, 200, {
      ok: true,
      fires: !!result.fires,
      finished: !!result.finished,
      table: rvbPublic(table, player),
      balance: player.balance
    });
  },


  'GET /api/finns/tables': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    finnsSweep();
    const limits = finnsLimits();
    const active = finnsActiveTableOf(player);
    const tables = Object.values(finnsTables())
      .filter((t) => t && t.phase !== 'done' && (t.seats || []).some((s) => !s.left))
      .map((t) => ({
        id: t.id,
        ante: round2(t.ante),
        pot: round2(t.pot || 0),
        hostName: t.hostName,
        phase: t.phase,
        seats: (t.seats || []).filter((s) => !s.left).length,
        maxSeats: FINNS.MAX_SEATS,
        seaCount: (t.sea || []).length,
        createdAt: Number(t.createdAt) || 0,
        isHost: t.hostId === player.id,
        joined: (t.seats || []).some((s) => s.playerId === player.id && !s.left)
      }))
      .sort((a, b) => (a.phase === 'lobby' ? 0 : 1) - (b.phase === 'lobby' ? 0 : 1) || b.createdAt - a.createdAt)
      .slice(0, 20);
    json(res, 200, {
      ok: true,
      tables,
      mine: active ? active.id : null,
      playerId: player.id,
      min: limits.min,
      max: limits.max,
      maxSeats: FINNS.MAX_SEATS,
      minSeats: FINNS.MIN_SEATS,
      ante: active ? round2(active.ante) : Math.max(limits.min, Math.min(100, limits.max))
    });
  },

  'POST /api/finns/table': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    finnsSweep();
    const limits = finnsLimits();
    const ante = Math.round(Number(body.ante) || 0);
    if (!(ante > 0)) return json(res, 400, { error: 'Välj en insats först' });
    if (ante < limits.min || ante > limits.max) {
      return json(res, 400, { error: `Insatsen måste vara mellan ${limits.min} och ${limits.max} kr` });
    }
    if (ante > player.balance) return json(res, 400, { error: 'Du har inte tillräckligt med spelmynt' });
    const already = finnsActiveTableOf(player);
    if (already) {
      return json(res, 409, {
        error: 'Du sitter redan vid ett bord',
        tableId: already.id,
        table: finnsPublic(already, player)
      });
    }

    const table = {
      id: uid(4),
      ante,
      pot: 0,
      phase: 'lobby',
      hostId: player.id,
      hostName: player.name,
      seats: [],
      sea: [],
      turn: -1,
      autoAt: 0,
      asks: 0,
      misses: 0,
      log: [],
      lastAsk: null,
      winner: null,
      winners: [],
      prize: 0,
      createdAt: now(),
      updatedAt: now()
    };
    table.seats.push({ playerId: player.id, name: player.name, hand: [], books: [], left: false, out: false, joinedAt: now() });
    finnsTakeAnte(player, ante, table);
    finnsLog(table, 'join', `🐟 ${player.name} öppnade bordet med ${Math.round(ante)} kr i insats.`);
    finnsTables()[table.id] = table;
    markDirty();
    json(res, 200, { ok: true, table: finnsPublic(table, player), balance: player.balance });
  },

  'POST /api/finns/join': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    finnsSweep();
    const table = finnsTable(body.id);
    if (!table) return json(res, 404, { error: 'Bordet finns inte längre' });

    const seat = finnsSeatOf(table, player.id);
    if (seat) return json(res, 200, { ok: true, table: finnsPublic(table, player), balance: player.balance });
    if (table.phase !== 'lobby') return json(res, 409, { error: 'Korten är redan utdelade – vänta på nästa bord' });
    if ((table.seats || []).filter((s) => !s.left).length >= FINNS.MAX_SEATS) {
      return json(res, 409, { error: 'Bordet är fullt' });
    }
    if (table.ante > player.balance) return json(res, 400, { error: 'Du har inte tillräckligt med spelmynt' });

    const other = finnsActiveTableOf(player);
    if (other && other.id !== table.id) {
      return json(res, 409, { error: 'Du sitter redan vid ett annat bord', tableId: other.id });
    }

    table.seats.push({
      playerId: player.id,
      name: player.name,
      hand: [],
      books: [],
      left: false,
      out: false,
      joinedAt: now()
    });
    finnsTakeAnte(player, table.ante, table);
    finnsLog(table, 'join', `➕ ${player.name} satte sig – kassan är ${Math.round(table.pot)} kr.`);
    finnsTouch(table);
    json(res, 200, { ok: true, table: finnsPublic(table, player), balance: player.balance });
  },

  'POST /api/finns/leave': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    const table = finnsTable(body.id);
    if (!table) return json(res, 404, { error: 'Bordet finns inte längre' });
    const seatIndex = finnsSeatIndex(table, player.id);
    if (seatIndex < 0) return json(res, 200, { ok: true, left: true, balance: player.balance });
    const seat = table.seats[seatIndex];

    seat.left = true;
    let refunded = 0;

    if (table.phase === 'lobby') {
      refunded = finnsRefund(player, table.ante);
      table.pot = round2(Math.max(0, (table.pot || 0) - table.ante));
      seat.hand = [];
      seat.books = [];
      finnsLog(table, 'leave', `${player.name} lämnade bordet och fick tillbaka sin insats.`);
      const rest = (table.seats || []).filter((s) => !s.left);
      if (!rest.length) {
        table.phase = 'done';
        table.finishedAt = now();
        table.prize = 0;
        table.winner = null;
        table.pot = 0;
      } else if (table.hostId === player.id) {
        table.hostId = rest[0].playerId;
        table.hostName = rest[0].name;
      }
    } else if (table.phase === 'playing') {
      seat.out = true;
      seat.hand = [];
      finnsLog(table, 'leave', `🚪 ${player.name} lämnade bordet – insatsen ligger kvar i kassan.`);
      const active = finnsActiveSeats(table);
      if (active.length < 2) {
        finnsFinish(table);
      } else if (Number(table.turn) === seatIndex) {
        finnsAdvance(table, seatIndex);
        finnsSettleTurn(table);
      }
    }

    finnsTouch(table);
    json(res, 200, {
      ok: true,
      left: true,
      refunded,
      balance: player.balance,
      table: finnsPublic(table, player)
    });
  },

  'POST /api/finns/start': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    finnsSweep();
    const table = finnsTable(body.id);
    if (!table) return json(res, 404, { error: 'Bordet finns inte längre' });
    if (table.hostId !== player.id) return json(res, 403, { error: 'Bara den som öppnade bordet kan dela ut korten' });
    if (table.phase !== 'lobby') return json(res, 409, { error: 'Korten är redan utdelade' });
    const seats = (table.seats || []).filter((s) => !s.left);
    if (seats.length < FINNS.MIN_SEATS) {
      return json(res, 400, { error: `Minst ${FINNS.MIN_SEATS} spelare behövs – bjud in någon mer` });
    }

    table.phase = 'playing';
    table.pot = round2(table.ante * seats.length);
    table.winner = null;
    table.winners = [];
    table.prize = 0;
    table.log = [];
    const dealt = finnsDeal(table);
    finnsLog(
      table,
      'start',
      `🎬 Korten är delade: ${dealt.length} spelare, ${table.handSize} kort var och ${table.sea.length} i sjön. ${table.seats[table.turn].name} börjar.`
    );
    table.updatedAt = now();
    finnsSettleTurn(table);
    finnsTouch(table);
    json(res, 200, { ok: true, table: finnsPublic(table, player), balance: player.balance });
  },

  'GET /api/finns/table': async (req, res, url) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    finnsSweep();
    const table = finnsTable(url.searchParams.get('id'));
    if (!table) return json(res, 404, { error: 'Bordet finns inte längre' });
    finnsAutoAdvance(table);
    json(res, 200, {
      ok: true,
      table: finnsPublic(table, player),
      balance: player.balance,
      playerId: player.id
    });
  },

  'POST /api/finns/ask': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    const table = finnsTable(body.id);
    if (!table) return json(res, 404, { error: 'Bordet finns inte längre' });
    if (table.phase !== 'playing') return json(res, 409, { error: 'Korten är inte utdelade' });
    finnsAutoAdvance(table);
    if (table.phase !== 'playing') {
      return json(res, 200, { ok: true, table: finnsPublic(table, player), balance: player.balance });
    }

    const seatIndex = finnsSeatIndex(table, player.id);
    if (seatIndex < 0) return json(res, 403, { error: 'Du sitter inte vid bordet' });
    if (table.seats[seatIndex].out) return json(res, 409, { error: 'Du är ute ur spelet' });
    if (Number(table.turn) !== seatIndex) {
      return json(res, 409, {
        error: 'Det är inte din tur – vänta på ' + ((table.seats[Number(table.turn)] || {}).name || 'nästa spelare')
      });
    }

    const targetIndex = Number(body.target);
    const result = finnsAsk(table, seatIndex, targetIndex, body.rank);
    if (result.error) return json(res, 400, { error: result.error });
    json(res, 200, {
      ok: true,
      hit: !!result.hit,
      drawn: result.drawn || null,
      keepsTurn: !!result.keepsTurn,
      table: finnsPublic(table, player),
      balance: player.balance
    });
  },

  'GET /api/inposter/tables': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    inpSweep();
    const limits = inpLimits();
    const active = inpActiveTableOf(player);
    json(res, 200, {
      ok: true,
      mine: active ? active.id : null,
      code: active ? active.code : null,
      playerId: player.id,
      min: limits.min,
      max: limits.max,
      ante: active ? round2(active.ante) : Math.max(limits.min, Math.min(100, limits.max)),
      minSeats: INP.MIN_SEATS,
      maxSeats: INP.MAX_SEATS,
      words: INP_WORDS.length,
      needAccount: accountBlocked(player)
    });
  },

  'POST /api/inposter/table': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    inpSweep();
    const limits = inpLimits();
    const ante = Math.round(Number(body.ante) || 0);
    if (!(ante > 0)) return json(res, 400, { error: 'Välj en insats först' });
    if (ante < limits.min || ante > limits.max) {
      return json(res, 400, { error: `Insatsen måste vara mellan ${limits.min} och ${limits.max} kr` });
    }
    if (ante > player.balance) return json(res, 400, { error: 'Du har inte tillräckligt med spelmynt' });
    const already = inpActiveTableOf(player);
    if (already) {
      return json(res, 409, {
        error: 'Du är redan med i ett spel',
        tableId: already.id,
        table: inpPublic(already, player)
      });
    }

    const table = {
      id: uid(4),
      code: inpNewCode(),
      ante,
      pot: 0,
      phase: 'lobby',
      hostId: player.id,
      hostName: player.name,
      seats: [],
      word: '',
      hint: '',
      round: 0,
      imposterCount: 0,
      phaseAt: 0,
      autoAt: 0,
      lastGuess: null,
      clueCount: 0,
      voteTally: [],
      result: null,
      log: [],
      prize: 0,
      createdAt: now(),
      updatedAt: now()
    };
    table.seats.push({
      playerId: player.id,
      name: player.name,
      emoji: inpEmblemOf(player.id),
      imposter: false,
      clue: '',
      vote: null,
      guess: '',
      left: false,
      joinedAt: now()
    });
    inpTakeAnte(player, ante, table);
    inpLog(table, 'join', `🎭 ${player.name} öppnade bordet med ${Math.round(ante)} kr i insats. Koden är ${table.code}.`);
    inpTables()[table.id] = table;
    markDirty();
    json(res, 200, { ok: true, table: inpPublic(table, player), balance: player.balance });
  },

  'POST /api/inposter/join': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    inpSweep();
    const table = inpByCode(body.code) || inpTable(body.id);
    if (!table) return json(res, 404, { error: 'Hittade inget spel med den koden' });

    const existing = inpSeatIndex(table, player.id);
    if (existing >= 0) {
      return json(res, 200, { ok: true, table: inpPublic(table, player), balance: player.balance });
    }
    if (table.phase !== 'lobby') return json(res, 409, { error: 'Spelet har redan börjat – vänta på nästa omgång' });
    if (inpActiveSeats(table).length >= INP.MAX_SEATS) return json(res, 409, { error: 'Spelet är fullt (12 spelare)' });
    if (table.ante > player.balance) return json(res, 400, { error: 'Du har inte tillräckligt med spelmynt' });

    const other = inpActiveTableOf(player);
    if (other && other.id !== table.id) {
      return json(res, 409, { error: 'Du är redan med i ett annat spel', tableId: other.id });
    }

    table.seats.push({
      playerId: player.id,
      name: player.name,
      emoji: inpEmblemOf(player.id),
      imposter: false,
      clue: '',
      vote: null,
      guess: '',
      left: false,
      joinedAt: now()
    });
    inpTakeAnte(player, table.ante, table);
    inpLog(table, 'join', `➕ ${player.name} gick med – kassan är ${Math.round(table.pot)} kr.`);
    inpTouch(table);
    json(res, 200, { ok: true, table: inpPublic(table, player), balance: player.balance });
  },

  'POST /api/inposter/leave': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    const table = inpTable(body.id) || inpByCode(body.code);
    if (!table) return json(res, 404, { error: 'Spelet finns inte längre' });
    const index = inpSeatIndex(table, player.id);
    if (index < 0) return json(res, 200, { ok: true, left: true, balance: player.balance });
    const seat = table.seats[index];

    let refunded = 0;
    if (table.phase === 'lobby') {
      seat.left = true;
      refunded = inpRefund(player, table.ante);
      table.pot = round2(Math.max(0, (table.pot || 0) - table.ante));
      inpLog(table, 'leave', `${player.name} lämnade och fick tillbaka sin insats.`);
      const rest = inpActiveSeats(table);
      if (!rest.length) {
        table.phase = 'done';
        table.finishedAt = now();
        table.pot = 0;
        table.prize = 0;
        table.result = null;
      } else if (table.hostId === player.id) {
        table.hostId = rest[0].playerId;
        table.hostName = rest[0].name;
        inpLog(table, 'host', `👑 ${rest[0].name} är ny spelledare.`);
      }
    } else if (table.phase !== 'done') {
      seat.left = true;
      inpLog(table, 'leave', `🚪 ${player.name} lämnade spelet – insatsen ligger kvar i kassan.`);
      if (inpActiveSeats(table).length < INP.MIN_SEATS) {
        inpFinish(table, { voided: true, reason: 'för få spelare kvar' });
      } else {
        if (table.hostId === player.id) {
          const rest = inpActiveSeats(table);
          table.hostId = rest[0].playerId;
          table.hostName = rest[0].name;
          inpLog(table, 'host', `👑 ${rest[0].name} är ny spelledare.`);
        }
        inpAdvanceIfReady(table);
      }
    }

    inpTouch(table);
    json(res, 200, {
      ok: true,
      left: true,
      refunded,
      balance: player.balance,
      table: inpPublic(table, player)
    });
  },

  'POST /api/inposter/start': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    inpSweep();
    const table = inpTable(body.id) || inpByCode(body.code);
    if (!table) return json(res, 404, { error: 'Spelet finns inte längre' });
    if (table.hostId !== player.id) return json(res, 403, { error: 'Bara spelledaren kan starta spelet' });
    if (table.phase !== 'lobby') return json(res, 409, { error: 'Spelet är redan igång' });
    if (inpActiveSeats(table).length < INP.MIN_SEATS) {
      return json(res, 400, { error: `Minst ${INP.MIN_SEATS} spelare behövs – bjud in med koden` });
    }

    inpDealRound(table);
    json(res, 200, { ok: true, table: inpPublic(table, player), balance: player.balance });
  },

  'GET /api/inposter/table': async (req, res, url) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    inpSweep();
    const table = inpTable(url.searchParams.get('id')) || inpByCode(url.searchParams.get('code'));
    if (!table) return json(res, 404, { error: 'Spelet finns inte längre' });
    inpAutoAdvance(table);
    json(res, 200, {
      ok: true,
      table: inpPublic(table, player),
      balance: player.balance,
      playerId: player.id
    });
  },

  'POST /api/inposter/clue': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    const table = inpTable(body.id) || inpByCode(body.code);
    if (!table) return json(res, 404, { error: 'Spelet finns inte längre' });
    inpAutoAdvance(table);
    if (table.phase !== 'clues') return json(res, 409, { error: 'Det är inte dags för ledtrådar längre' });
    const index = inpSeatIndex(table, player.id);
    if (index < 0) return json(res, 403, { error: 'Du är inte med i spelet' });
    const seat = table.seats[index];
    if (seat.clue) return json(res, 409, { error: 'Du har redan gett din ledtråd' });
    /* Ledtrådarna tas i tur och ordning – bara den som är på tur får skriva. */
    const turn = inpNextClueSeat(table);
    if (turn && turn.playerId !== player.id) {
      return json(res, 409, { error: `Det är ${turn.name}s tur att ge en ledtråd` });
    }

    const text = String(body.text || '').trim().replace(/\s+/g, ' ');
    if (text.length < 2) return json(res, 400, { error: 'Skriv minst ett ord som ledtråd' });
    if (text.split(' ').length > 1) return json(res, 400, { error: 'Håll dig till ett enda ord – inga mellanslag' });
    if (inpNorm(text) === inpNorm(table.word)) return json(res, 400, { error: 'Säg inte ordet rakt ut – ge en ledtråd' });

    seat.clue = text.slice(0, 40);
    table.clueCount = inpActiveSeats(table).filter((s) => s.clue).length;
    inpTouch(table);
    inpAdvanceIfReady(table);
    /* Nästa spelare får en egen klocka i stället för att alla delar på samma tid. */
    if (table.phase === 'clues') {
      const after = inpClueTurn(table);
      table.autoAt = now() + INP.CLUE_TURN_MS;
      if (after) inpLog(table, 'ledtråd', `💬 ${seat.name}: ${seat.clue} – nu är det ${after.name}s tur.`);
      inpTouch(table);
    }
    json(res, 200, { ok: true, table: inpPublic(table, player), balance: player.balance });
  },

  'POST /api/inposter/vote': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    const table = inpTable(body.id) || inpByCode(body.code);
    if (!table) return json(res, 404, { error: 'Spelet finns inte längre' });
    inpAutoAdvance(table);
    if (table.phase !== 'vote') return json(res, 409, { error: 'Det är inte dags att rösta' });
    const index = inpSeatIndex(table, player.id);
    if (index < 0) return json(res, 403, { error: 'Du är inte med i spelet' });
    const seat = table.seats[index];
    if (seat.vote !== null && seat.vote !== undefined) return json(res, 409, { error: 'Du har redan röstat' });

    const target = Number(body.target);
    if (!Number.isInteger(target) || target < 0 || target >= (table.seats || []).length) {
      return json(res, 400, { error: 'Rösta på någon av spelarna' });
    }
    if (target === index) return json(res, 400, { error: 'Du kan inte rösta på dig själv' });
    if (!table.seats[target] || table.seats[target].left) return json(res, 400, { error: 'Den spelaren är inte kvar' });

    seat.vote = target;
    inpTouch(table);
    inpAdvanceIfReady(table);
    json(res, 200, { ok: true, table: inpPublic(table, player), balance: player.balance });
  },

  'POST /api/inposter/guess': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    const table = inpTable(body.id) || inpByCode(body.code);
    if (!table) return json(res, 404, { error: 'Spelet finns inte längre' });
    inpAutoAdvance(table);
    if (table.phase !== 'guess') return json(res, 409, { error: 'Det är inte dags att gissa' });
    const index = inpSeatIndex(table, player.id);
    if (index < 0) return json(res, 403, { error: 'Du är inte med i spelet' });
    const seat = table.seats[index];
    if (!seat.imposter) return json(res, 403, { error: 'Bara inposterna får gissa' });
    if (seat.guess) return json(res, 409, { error: 'Du har redan gissat' });

    const guess = String(body.word || '').trim();
    if (guess.length < 2) return json(res, 400, { error: 'Skriv vilket ord du tror det är' });
    seat.guess = guess.slice(0, 40);
    inpTouch(table);
    inpAdvanceIfReady(table);
    json(res, 200, { ok: true, table: inpPublic(table, player), balance: player.balance });
  },

  'POST /api/inposter/next': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    const table = inpTable(body.id) || inpByCode(body.code);
    if (!table) return json(res, 404, { error: 'Spelet finns inte längre' });
    if (table.hostId !== player.id) return json(res, 403, { error: 'Bara spelledaren kan gå vidare' });
    if (table.phase === 'lobby') return json(res, 409, { error: 'Starta spelet först' });
    if (table.phase === 'done') return json(res, 409, { error: 'Omgången är redan klar' });
    inpLog(table, 'fas', '⏭ Spelledaren gick vidare.');
    if (table.phase === 'clues') {
      table.phase = 'vote';
      table.phaseAt = now();
      table.autoAt = now() + INP.VOTE_MS;
    } else if (table.phase === 'vote') {
      inpTally(table);
    } else if (table.phase === 'guess') {
      inpSettleGuess(table);
    }
    inpTouch(table);
    json(res, 200, { ok: true, table: inpPublic(table, player), balance: player.balance });
  },

  'POST /api/inposter/again': async (req, res) => {
    const player = rvbPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    const table = inpTable(body.id) || inpByCode(body.code);
    if (!table) return json(res, 404, { error: 'Spelet finns inte längre' });
    if (table.hostId !== player.id) return json(res, 403, { error: 'Bara spelledaren kan starta en ny omgång' });
    if (table.phase !== 'done') return json(res, 409, { error: 'Omgången är inte klar än' });
    const seats = inpActiveSeats(table);
    if (seats.length < INP.MIN_SEATS) {
      return json(res, 400, { error: `Minst ${INP.MIN_SEATS} spelare behövs – bjud in med koden` });
    }
    const broke = seats.filter((seat) => {
      const p = db.players[seat.playerId];
      return !p || p.balance < table.ante;
    });
    if (broke.length) {
      return json(res, 400, { error: `${broke.map((s) => s.name).join(', ')} har inte råd med insatsen` });
    }

    table.pot = 0;
    seats.forEach((seat) => {
      const p = db.players[seat.playerId];
      if (p) inpTakeAnte(p, table.ante, table);
    });
    inpDealRound(table);
    table.id = table.id; // samma bord och kod – alla sitter kvar
    json(res, 200, { ok: true, table: inpPublic(table, player), balance: player.balance });
  },

  /* ------------------------------ roulette mot varandra ------------------------------ */

  'GET /api/roulette/tables': async (req, res) => {
    const player = rubPlayerOrError(req, res);
    if (!player) return;
    rubSweepAll();
    const mine = rubActiveTableOf(player);
    const tables = Object.values(rubTables())
      .filter((t) => t && typeof t === 'object' && !t.closed)
      .map((t) => {
        rubSweep(t);
        const seats = rubSeats(t);
        return {
          id: t.id,
          phase: t.phase === 'result' ? 'result' : 'betting',
          round: Number(t.round) || 1,
          spins: Number(t.spins) || 0,
          hostName: t.hostName,
          seats: seats.length,
          maxSeats: RUB.MAX_SEATS,
          pot: round2(seats.reduce((sum, s) => sum + (Number(s.staked) || 0), 0)),
          isHost: t.hostId === player.id,
          joined: seats.some((s) => s.playerId === player.id),
          createdAt: Number(t.createdAt) || 0
        };
      })
      .filter((t) => t.seats > 0)
      .sort((a, b) => b.seats - a.seats || b.createdAt - a.createdAt);
    const limits = rubLimits();
    json(res, 200, {
      tables,
      mine: mine ? mine.id : '',
      min: limits.min,
      max: limits.max,
      balance: player.balance
    });
  },

  'POST /api/roulette/table': async (req, res) => {
    const player = rubPlayerOrError(req, res);
    if (!player) return;
    rubSweepAll();
    const existing = rubActiveTableOf(player);
    if (existing) {
      return json(res, 409, {
        error: 'Du sitter redan vid ett bord',
        tableId: existing.id,
        table: rubPublic(existing, player)
      });
    }
    const id = uid(8);
    const table = {
      id,
      hostId: player.id,
      hostName: player.name,
      createdAt: now(),
      updatedAt: now(),
      phase: 'betting',
      round: 1,
      spins: 0,
      number: null,
      deadline: now() + RUB.BET_MS,
      resultUntil: 0,
      lastResults: [],
      seats: [],
      log: []
    };
    table.seats.push({
      playerId: player.id,
      name: player.name,
      joinedAt: now(),
      left: false,
      chips: {},
      staked: 0,
      payout: 0,
      total: 0
    });
    rubTables()[id] = table;
    rubLog(table, 'fas', `🎡 ${player.name} öppnade bordet. Alla satsar på samma hjul – lägg dina marker.`);
    rubTouch(table);
    json(res, 200, { ok: true, table: rubPublic(table, player), balance: player.balance });
  },

  'POST /api/roulette/join': async (req, res) => {
    const player = rubPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    const table = rubTable(body.id);
    if (!table || table.closed) return json(res, 404, { error: 'Bordet finns inte längre' });
    rubSweepAll();
    rubSweep(table);

    const mine = rubActiveTableOf(player);
    if (mine && mine.id !== table.id) {
      return json(res, 409, { error: 'Du sitter redan vid ett annat bord', tableId: mine.id });
    }
    const seat = rubSeatOf(table, player.id);
    if (seat) {
      return json(res, 200, { ok: true, table: rubPublic(table, player), balance: player.balance });
    }
    if (rubSeats(table).length >= RUB.MAX_SEATS) {
      return json(res, 400, { error: `Bordet är fullt (${RUB.MAX_SEATS} spelare)` });
    }
    table.seats.push({
      playerId: player.id,
      name: player.name,
      joinedAt: now(),
      left: false,
      chips: {},
      staked: 0,
      payout: 0,
      total: 0
    });
    rubLog(table, 'fas', `➕ ${player.name} satte sig vid bordet.`);
    rubTouch(table);
    json(res, 200, { ok: true, table: rubPublic(table, player), balance: player.balance });
  },

  'POST /api/roulette/leave': async (req, res) => {
    const player = rubPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    const table = rubTable(body.id);
    if (!table) return json(res, 404, { error: 'Bordet finns inte längre' });
    const seat = rubSeatOf(table, player.id);
    if (!seat) return json(res, 200, { ok: true, balance: player.balance });

    /* Markerna som ligger på bordet betalas tillbaka – inget dras av. */
    const back = rubRefund(player, round2(seat.staked || 0));
    seat.staked = 0;
    seat.chips = {};
    seat.payout = 0;
    seat.left = true;
    rubLog(table, 'fas', `➖ ${player.name} lämnade bordet${back ? ` och fick tillbaka ${Math.round(back)} kr` : ''}.`);

    /* Har värden gått lämnar ordförarskapet vidare till nästa spelare. */
    const left = rubSeats(table);
    if (!left.length) {
      delete rubTables()[table.id];
      markDirty();
      return json(res, 200, { ok: true, closed: true, balance: player.balance });
    }
    if (table.hostId === player.id) {
      table.hostId = left[0].playerId;
      table.hostName = left[0].name;
      rubLog(table, 'fas', `👑 ${left[0].name} är värd nu.`);
    }
    rubSweep(table);
    rubTouch(table);
    json(res, 200, { ok: true, table: rubPublic(table, player), balance: player.balance });
  },

  'GET /api/roulette/table': async (req, res, url) => {
    const player = rubPlayerOrError(req, res);
    if (!player) return;
    const table = rubTable((url.searchParams.get('id') || '').trim());
    if (!table || table.closed) return json(res, 404, { error: 'Bordet finns inte längre' });
    rubSweep(table);
    json(res, 200, { table: rubPublic(table, player), balance: player.balance });
  },

  'POST /api/roulette/bet': async (req, res) => {
    const player = rubPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    const table = rubTable(body.id);
    if (!table || table.closed) return json(res, 404, { error: 'Bordet finns inte längre' });
    rubSweep(table);
    const out = rubSetBets(table, player, body.chips);
    if (out.status !== 200) return json(res, out.status, { error: out.error, balance: player.balance });
    /* Har alla lagt sina marker ska hjulet snurra med en gång – spelaren som
       lade den sista markern får se resultatet direkt i stället för att vänta
       på nästa poll. */
    rubSweep(table);
    json(res, 200, { ok: true, table: rubPublic(table, player), balance: player.balance });
  },

  /* Ensamspelet: servern drar numret, räknar vinsten och betalar ut. */
  'POST /api/roulette/spin': async (req, res) => {
    const player = rubPlayerOrError(req, res);
    if (!player) return;
    const body = await readBody(req);
    const raw = body.chips && typeof body.chips === 'object' ? body.chips : {};
    /* Ett vad som inte finns (t.ex. rött) ska sägas rakt ut. */
    const unknown = Object.keys(raw).filter((key) => !RUB_KEYS.has(key));
    if (unknown.length) return json(res, 400, { error: `Det går inte att satsa på ${unknown[0]}` });
    const chips = rubCleanChips(raw);
    const count = rubBetCount(chips);
    if (!count) return json(res, 400, { error: 'Lägg minst en marker' });
    if (count > RUB.MAX_BETS) {
      return json(res, 400, { error: `Högst ${RUB.MAX_BETS} olika vad per snurr` });
    }
    const total = rubChipsTotal(chips);
    const { min, max } = rubLimits();
    if (total < min) return json(res, 400, { error: `Lägsta insats är ${Math.round(min)} kr` });
    if (total > max) return json(res, 400, { error: `Högsta insats är ${Math.round(max)} kr` });
    if (total > player.balance) {
      return json(res, 400, { error: 'Du har inte tillräckligt med spelmynt – ta en bonus!' });
    }

    /* Tvingad förlust gäller bara det här snurret. */
    const rig = consumeRouletteRig(player, total);

    player.balance = round2(player.balance - total);
    player.wagered = round2((player.wagered || 0) + total);
    player.rounds = (player.rounds || 0) + 1;
    bumpGame(player, 'roulette', 'bet', total);
    logTransaction(player, 'insats', 'roulette', -total, player.balance);

    const number = rig === 'lose' ? rusLosingPocket(chips) : crypto.randomInt(0, 37);
    const payout = Math.min(CREDIT_MAX, rusPayout(player, chips, number));
    if (payout > 0) {
      player.balance = round2(player.balance + payout);
      player.won = round2((player.won || 0) + payout);
      bumpGame(player, 'roulette', 'win', payout);
      logTransaction(player, 'vinst', 'roulette', payout, player.balance);
    }
    markDirty();
    json(res, 200, {
      number,
      payout,
      stake: total,
      net: round2(payout - total),
      balance: player.balance,
      rig
    });
  },

    'GET /api/hast': async (req, res) => {
      const player = hastPlayerOrError(req, res);
      if (!player) return;
      json(res, 200, { ...hastBook(), balance: player.balance });
    },

    /* Hela loppet avgörs här: insatsen dras, vinnaren dras och vinsten
       betalas ut. Klienten får bara ordningen att rita – den kan inte välja
       häst efteråt eller hitta på en vinst. */
    'POST /api/hast/race': async (req, res) => {
      const player = hastPlayerOrError(req, res);
      if (!player) return;
      const body = await readBody(req);

      const horseId = String(body.horseId || '').trim();
      const pick = HAST_BOOK.findIndex((h) => h.id === horseId);
      if (pick < 0) return json(res, 400, { error: 'Välj en häst först' });

      const amount = Math.round(Number(body.amount) || 0);
      const { min, max } = rubLimits();
      if (!(amount > 0)) return json(res, 400, { error: 'Ogiltig insats' });
      if (amount < min) return json(res, 400, { error: `Lägsta insats är ${Math.round(min)} kr` });
      if (amount > max) return json(res, 400, { error: `Högsta insats är ${Math.round(max)} kr` });
      if (amount > player.balance) {
        return json(res, 400, { error: 'Du har inte tillräckligt med spelmynt – ta en bonus!' });
      }

      player.balance = round2(player.balance - amount);
      player.wagered = round2((player.wagered || 0) + amount);
      player.rounds = (player.rounds || 0) + 1;
      bumpGame(player, HAST_GAME, 'bet', amount);
      logTransaction(player, 'insats', HAST_GAME, -amount, player.balance);

      const winner = hastDraw();
      const horse = HAST_BOOK[winner];
      const won = winner === pick;
      const payout = won ? Math.min(CREDIT_MAX, round2(amount * horse.odds)) : 0;
      if (payout > 0) {
        player.balance = round2(player.balance + payout);
        player.won = round2((player.won || 0) + payout);
        bumpGame(player, HAST_GAME, 'win', payout);
        logTransaction(player, 'vinst', HAST_GAME, payout, player.balance);
      }

      const order = hastOrder(winner);
      markDirty();
      json(res, 200, {
        ok: true,
        winner: horse.id,
        winnerName: horse.name,
        order: order.map((i) => HAST_BOOK[i].id),
        placing: order.indexOf(pick) + 1,
        betOn: horseId,
        odds: HAST_BOOK[pick].odds,
        won,
        stake: amount,
        payout,
        net: round2(payout - amount),
        balance: player.balance
      });
    },

    /* ------------------------------ ateljén ------------------------------ */

    'GET /api/atelje': async (req, res) => {
      const player = findPlayerByToken(req);
      if (!player) return json(res, 401, { error: 'Ingen giltig session' });
      if (player.banned) return json(res, 403, { error: 'Kontot är avstängt', banned: true });
      /* Bara läsning – ingen skrivning. */
      json(res, 200, { ok: true, ...ateljeState(player) });
    },

    'POST /api/atelje/buy': async (req, res) => {
      const player = findPlayerByToken(req);
      if (!player) return json(res, 401, { error: 'Ingen giltig session' });
      if (player.banned) return json(res, 403, { error: 'Kontot är avstängt', banned: true });
      if (isPaused(player)) return json(res, 403, pausedBody(player));
      if (accountBlocked(player)) {
        return json(res, 403, { error: ACCOUNT_REQUIRED, needAccount: true });
      }
      const body = await readBody(req);
      const item = ATELJE_BY_ID.get(String(body.id || ''));
      if (!item) return json(res, 404, { error: 'Saken finns inte i ateljén' });
      if (ateljeOwns(player, item.id)) return json(res, 409, { error: 'Du har redan ' + item.name });
      const locked = ateljeLocked(player, item);
      if (locked) {
        return json(res, 403, {
          error: `${item.name} låses upp när du har ${locked.quizCorrect} rätt svar (du har ${locked.have})`,
          locked: true,
          need: locked.quizCorrect,
          have: locked.have
        });
      }
      if (item.price > player.balance) {
        return json(res, 400, { error: 'Du har inte tillräckligt med spelmynt – plugga lite först' });
      }
      player.balance = round2(player.balance - item.price);
      const owned = Array.isArray(player.owned) ? player.owned : [];
      owned.push(item.id);
      player.owned = owned;
      logTransaction(player, 'köp', 'atelje', -item.price, player.balance);
      markDirty();
      json(res, 200, { ok: true, item: { id: item.id, name: item.name, price: item.price }, ...ateljeState(player) });
    },

    'POST /api/atelje/look': async (req, res) => {
      const player = findPlayerByToken(req);
      if (!player) return json(res, 401, { error: 'Ingen giltig session' });
      if (player.banned) return json(res, 403, { error: 'Kontot är avstängt', banned: true });
      const body = await readBody(req);
      const wanted = body.look && typeof body.look === 'object' ? body.look : body;
      /* Spara önskat utseende, men rita alltid bara det spelaren äger. */
      player.look = {
        emblem: String(wanted.emblem || ''),
        accent: String(wanted.accent || ''),
        color: String(wanted.color || ''),
        room: Array.isArray(wanted.room) ? wanted.room.slice(0, ATELJE_ROOM_SLOTS).map((id) => String(id || '')) : []
      };
      const look = ateljeLook(player);
      player.look = look;
      markDirty();
      json(res, 200, { ok: true, ...ateljeState(player) });
    },


    /* ---------- Pokémon-kort ----------
       Allt som kostar eller ger mynt räknas här på servern. Klienten får
       bara veta priser, odds och vad som ligger på marknaden. */

    'GET /api/pokemon': async (req, res) => {
      const player = findPlayerByToken(req);
      if (!player) return json(res, 401, { error: 'Ingen giltig session' });
      if (player.banned) return json(res, 403, { error: 'Kontot är avstängt', banned: true });
      /* Bara läsning – ingen skrivning. */
      json(res, 200, { ok: true, ...pokemonState(player) });
    },

    'POST /api/pokemon/pack': async (req, res) => {
      const player = pokemonGate(req, res);
      if (!player) return;
      const cards = pokemonCards(player);
      if (cards.length >= POKEMON_CARD_LIMIT) {
        return json(res, 400, {
          error: `Du har ${POKEMON_CARD_LIMIT} kort – sälj några innan du öppnar fler`
        });
      }
      if (player.balance < POKEMON_PACK_PRICE) {
        return json(res, 400, { error: 'Du har inte tillräckligt med spelmynt – plugga lite först' });
      }
      player.balance = round2(player.balance - POKEMON_PACK_PRICE);
      const card = newPokemonCard();
      cards.unshift(card);
      logTransaction(player, 'köp', 'pokemon', -POKEMON_PACK_PRICE, player.balance);
      markDirty();
      json(res, 200, { ok: true, card, value: pokemonValue(card.rarity), ...pokemonState(player) });
    },

    'POST /api/pokemon/sell': async (req, res) => {
      const player = pokemonGate(req, res);
      if (!player) return;
      const body = await readBody(req);
      const cards = pokemonCards(player);
      const index = cards.findIndex((card) => card && card.id === String(body.cardId || ''));
      if (index < 0) return json(res, 404, { error: 'Du har inte det kortet' });
      const card = cards[index];
      const value = pokemonValue(card.rarity);
      cards.splice(index, 1);
      player.balance = round2(player.balance + value);
      logTransaction(player, 'sålt kort', `pokemon ${card.name}`, value, player.balance);
      markDirty();
      json(res, 200, { ok: true, sold: card, value, ...pokemonState(player) });
    },

    'POST /api/pokemon/list': async (req, res) => {
      const player = pokemonGate(req, res);
      if (!player) return;
      const body = await readBody(req);
      const price = Math.round(Number(body.price) || 0);
      if (!(price > 0)) return json(res, 400, { error: 'Sätt ett pris på kortet' });
      if (price > MAX_STAKE) return json(res, 400, { error: 'Priset är för högt' });
      const cards = pokemonCards(player);
      const index = cards.findIndex((card) => card && card.id === String(body.cardId || ''));
      if (index < 0) return json(res, 404, { error: 'Du har inte det kortet' });
      const card = cards.splice(index, 1)[0];
      const market = pokemonMarketList();
      market.unshift({
        id: uid(6),
        cardId: card.id,
        name: card.name,
        emoji: card.emoji,
        rarity: card.rarity,
        price,
        sellerId: player.id,
        sellerName: player.name,
        at: now()
      });
      db.pokemonMarket = market.slice(0, KEEP.pokemonMarket);
      markDirty();
      json(res, 200, { ok: true, ...pokemonState(player) });
    },

    'POST /api/pokemon/unlist': async (req, res) => {
      const player = pokemonGate(req, res);
      if (!player) return;
      const body = await readBody(req);
      const market = pokemonMarketList();
      const index = market.findIndex(
        (listing) => listing && listing.id === String(body.listingId || '') && listing.sellerId === player.id
      );
      if (index < 0) return json(res, 404, { error: 'Kortet ligger inte ute' });
      const cards = pokemonCards(player);
      if (cards.length >= POKEMON_CARD_LIMIT) {
        return json(res, 400, { error: 'Samlingen är full – sälj något först' });
      }
      const listing = market.splice(index, 1)[0];
      cards.unshift({ id: listing.cardId, name: listing.name, emoji: listing.emoji, rarity: listing.rarity, at: listing.at });
      markDirty();
      json(res, 200, { ok: true, ...pokemonState(player) });
    },

    'POST /api/pokemon/buy': async (req, res) => {
      const player = pokemonGate(req, res);
      if (!player) return;
      const body = await readBody(req);
      const market = pokemonMarketList();
      const index = market.findIndex((listing) => listing && listing.id === String(body.listingId || ''));
      if (index < 0) return json(res, 404, { error: 'Kortet är redan sålt' });
      const listing = market[index];
      if (listing.sellerId === player.id) return json(res, 400, { error: 'Det är ditt eget kort' });
      const seller = db.players[listing.sellerId];
      if (!seller) return json(res, 409, { error: 'Säljaren finns inte längre' });
      const price = Math.round(Number(listing.price) || 0);
      if (!(price > 0)) return json(res, 400, { error: 'Priset är fel' });
      if (player.balance < price) return json(res, 400, { error: 'Du har inte tillräckligt med spelmynt' });
      const cards = pokemonCards(player);
      if (cards.length >= POKEMON_CARD_LIMIT) {
        return json(res, 400, { error: 'Samlingen är full – sälj något först' });
      }

      market.splice(index, 1);
      player.balance = round2(player.balance - price);
      cards.unshift({ id: listing.cardId, name: listing.name, emoji: listing.emoji, rarity: listing.rarity, at: listing.at });
      seller.balance = round2(seller.balance + price);
      logTransaction(player, 'köp', `pokemon ${listing.name}`, -price, player.balance);
      logTransaction(seller, 'sålt kort', `pokemon ${listing.name}`, price, seller.balance);
      markDirty();
      json(res, 200, { ok: true, bought: listing, ...pokemonState(player) });
    },

    /* Diagnostik: verifierar lagring och hela API-kedjan. Kräver admin-koden. */
    'GET /api/selftest': async (req, res, url) => {
      const key = String(url.searchParams.get('key') || '');
      if (key.toLowerCase() !== ADMIN_CODE.toLowerCase()) return json(res, 401, { error: 'Kräver kod' });

      const started = now();
      const steps = [];
      let failed = null;

      const fakeRes = () => ({
        statusCode: 200,
        headersSent: false,
        body: '',
        writeHead(code) {
          this.statusCode = code;
          this.headersSent = true;
          return this;
        },
        end(body) {
          this.body = body || '';
          this.headersSent = true;
        }
      });

      const call = async (method, path, { body, headers } = {}) => {
        // Frågesträngen hör till anropet, inte till rutten.
        const route = routes[method + ' ' + String(path).split('?')[0]];
        if (!route) throw new Error('Saknar route ' + method + ' ' + path);
        const out = fakeRes();
        await route({ method, headers: headers || {}, body }, out, new URL('http://selftest' + path));
        const data = out.body ? JSON.parse(out.body) : {};
        data.__status = out.statusCode;
        return data;
      };

      const check = (name, ok, info) => {
        steps.push({ name, ok: !!ok, info: info === undefined ? null : info });
        if (!ok) throw new Error(name);
      };

      let guest = null;
      let guestB = null;
      let guestC = null;
      let adminToken = null;
      try {
        guest = await call('POST', '/api/guest', { body: { name: '__selftest__' } });
        check('skapa gästkonto', guest.token && guest.player.balance === db.settings.startBalance, guest.player.balance);

        const token = guest.token;

        /* Ett gästkonto får inte spela förrän spelaren har skapat ett konto. */
        const guestBet = await call('POST', '/api/bet', {
          headers: { 'x-token': token },
          body: { game: 'slots', amount: 10 }
        });
        const guestCredit = await call('POST', '/api/credit', {
          headers: { 'x-token': token },
          body: { game: 'slots', amount: 10 }
        });
        check(
          'gäst utan konto nekas spela',
          guestBet.__status === 403 && guestBet.needAccount === true && guestCredit.__status === 403,
          { insats: guestBet.__status, vinst: guestCredit.__status }
        );

        const reg = await call('POST', '/api/auth/register', {
          headers: { 'x-token': token },
          body: { name: '__selftest__', pin: '1234' }
        });
        check('skapa konto med PIN', reg.player && reg.player.hasPin === true && reg.player.isGuest === false);

        const relogin = await call('POST', '/api/auth/login', { body: { name: '__selftest__', pin: '1234' } });
        check('logga in med namn + PIN', relogin.player && relogin.player.id === guest.player.id);

        const bet = await call('POST', '/api/bet', { headers: { 'x-token': relogin.token }, body: { game: 'selftest', amount: 100 } });
        check('insats dras', bet.balance === guest.player.balance - 100, bet.balance);
        const token2 = relogin.token;

        const credit = await call('POST', '/api/credit', {
          headers: { 'x-token': token2 },
          body: { game: 'selftest', amount: 250, ticket: bet.ticket }
        });
        check(
          'vinst krediteras mot insatsens kvitto',
          credit.balance === bet.balance + 250 && credit.credited === 250 && credit.capped === false,
          credit.balance
        );

        // En riktig storvinst får inte klippas – hela beloppet ska in på kontot.
        const bigBet = await call('POST', '/api/bet', {
          headers: { 'x-token': token2 },
          body: { game: 'slots', amount: 2000 }
        });
        const big = await call('POST', '/api/credit', {
          headers: { 'x-token': token2 },
          body: { game: 'slots', amount: 1000000, ticket: bigBet.ticket }
        });
        check(
          'storvinst betalas ut i sin helhet',
          big.capped === false && big.credited === 1000000 && big.balance === bigBet.balance + 1000000,
          { credited: big.credited, capped: big.capped, balance: big.balance }
        );

        const bonus = await call('POST', '/api/bonus', { headers: { 'x-token': token2 } });
        check('bonus fungerar', bonus.balance === big.balance + db.settings.dailyBonus, bonus.balance);

        const me = await call('GET', '/api/me', { headers: { 'x-token': token2 } });
        check('session läses', me.player && me.player.id === guest.player.id);

        /* Roulette: servern drar numret och betalar ut efter sina egna odds. */
        const ruSpin = await call('POST', '/api/roulette/spin', {
          headers: { 'x-token': token2 },
          body: { chips: { odd: 25 } }
        });
        check(
          'roulette: servern drar numret och gör upp själv',
          ruSpin.__status === 200 &&
            ruSpin.number >= 0 &&
            ruSpin.number <= 36 &&
            ruSpin.stake === 25 &&
            ruSpin.payout === (ruSpin.number !== 0 && ruSpin.number % 2 === 1 ? 50 : 0) &&
            ruSpin.balance === me.player.balance - 25 + ruSpin.payout,
          { nummer: ruSpin.number, insats: ruSpin.stake, vinst: ruSpin.payout }
        );

        /* Ett enkelnummer betalar 36× – vinsten räknas av servern. */
        const ruStraight = await call('POST', '/api/roulette/spin', {
          headers: { 'x-token': token2 },
          body: { chips: { 'n:7': 25 } }
        });
        check(
          'roulette: enkelnumret ger 36× när det slår in',
          ruStraight.__status === 200 &&
            (ruStraight.number === 7 ? ruStraight.payout >= 900 : ruStraight.payout === 0) &&
            ruStraight.balance === ruSpin.balance - 25 + ruStraight.payout,
          { nummer: ruStraight.number, vinst: ruStraight.payout }
        );

        /* Hästarna: servern har åtta hästar med odds, drar loppet och
           betalar ut vinsten själv. */
        const hastBook = await call('GET', '/api/hast', { headers: { 'x-token': token2 } });
        check(
          'hästarna: banan har åtta hästar med odds och en utbetalning över 100 %',
          hastBook.__status === 200 &&
            Array.isArray(hastBook.horses) &&
            hastBook.horses.length === 8 &&
            hastBook.horses.every((h) => h.odds > 1 && h.percent > 0) &&
            hastBook.rtp > 100 &&
            Math.abs(hastBook.horses.reduce((sum, h) => sum + 1 / h.odds, 0) * hastBook.rtp - 100) < 1,
          {
            hästar: (hastBook.horses || []).length,
            odds: (hastBook.horses || []).map((h) => h.odds),
            tillbaka: hastBook.rtp
          }
        );

        const hastSaldo = (await call('GET', '/api/me', { headers: { 'x-token': token2 } })).player.balance;
        const hastPick = (hastBook.horses || [])[0] || { id: 'askan', odds: 4.5 };
        const hastRace = await call('POST', '/api/hast/race', {
          headers: { 'x-token': token2 },
          body: { horseId: hastPick.id, amount: 25 }
        });
        check(
          'hästarna: insatsen dras, loppet avgörs och vinsten betalas ut',
          hastRace.__status === 200 &&
            Array.isArray(hastRace.order) &&
            hastRace.order.length === 8 &&
            hastRace.order[0] === hastRace.winner &&
            hastRace.balance === hastSaldo - 25 + hastRace.payout &&
            (hastRace.won ? hastRace.payout === 25 * hastPick.odds : hastRace.payout === 0),
          {
            vinnare: hastRace.winnerName,
            insats: 25,
            vinst: hastRace.payout,
            saldo: hastRace.balance
          }
        );

        const hastFusk = await call('POST', '/api/hast/race', {
          headers: { 'x-token': token2 },
          body: { horseId: 'finns-inte', amount: 25 }
        });
        check(
          'hästarna: en häst som inte finns nekas',
          hastFusk.__status === 400,
          { status: hastFusk.__status }
        );

        /* Anti-fusket: en vinst utan betald insats betalas inte ut. */
        const fuskUtan = await call('POST', '/api/credit', {
          headers: { 'x-token': token2 },
          body: { game: 'scratch', amount: 5000 }
        });
        check(
          'fusk: vinst utan kvitto stoppas',
          fuskUtan.__status === 409 && fuskUtan.credited === 0 && fuskUtan.flagged === true,
          { status: fuskUtan.__status, krediterat: fuskUtan.credited }
        );

        /* Anti-fusket: en orimlig vinst klipps till vad oddsen kan ge. */
        const fuskBet = await call('POST', '/api/bet', {
          headers: { 'x-token': token2 },
          body: { game: 'scratch', amount: 25 }
        });
        const fuskStor = await call('POST', '/api/credit', {
          headers: { 'x-token': token2 },
          body: { game: 'scratch', amount: 1000000, ticket: fuskBet.ticket }
        });
        check(
          'fusk: orimlig vinst klipps och flaggas',
          fuskStor.__status === 200 &&
            fuskStor.capped === true &&
            fuskStor.credited === 25 * ANTI_MAX_MULT.scratch &&
            fuskStor.flagged === true,
          { begärt: 1000000, utbetalt: fuskStor.credited, tak: 25 * ANTI_MAX_MULT.scratch }
        );

        const antiSeen = antiReport();
        check(
          'fusk: försöken hamnar i anti-fusklistan',
          antiSeen.totals.attempts >= 2 &&
            antiSeen.players.some((row) => row.playerId === guest.player.id && row.count >= 2),
          antiSeen.totals
        );

        /* Rysk roulette går också via bet/credit – insatsen dras, vinsten
           krediteras och rundan hamnar i spelarens statistik. */
        const rvBet = await call('POST', '/api/bet', {
          headers: { 'x-token': token2 },
          body: { game: 'revolver', amount: 25 }
        });
        const rvWin = await call('POST', '/api/credit', {
          headers: { 'x-token': token2 },
          body: { game: 'revolver', amount: 40, ticket: rvBet.ticket }
        });
        const rvMe = await call('GET', '/api/me', { headers: { 'x-token': token2 } });
        const rvStats = (rvMe.player && rvMe.player.gameStats && rvMe.player.gameStats.revolver) || {};
        check(
          'rysk roulette: insats, vinst och statistik',
          rvBet.balance === fuskStor.balance - 25 &&
            rvWin.balance === rvBet.balance + 40 &&
            rvStats.rounds === 1 &&
            rvStats.wagered === 25 &&
            rvStats.won === 40,
          { insats: 25, vinst: 40, saldo: rvWin.balance, rundor: rvStats.rounds }
        );

        /* Rysk roulette mot varandra: två konton vid samma bord, båda lägger
           samma insats i kassan och servern avgör vem som står kvar. */
        guestB = await call('POST', '/api/guest', { body: { name: '' } });
        let regB = await call('POST', '/api/auth/register', {
          headers: { 'x-token': guestB.token },
          body: { name: '__selftest_b__', pin: '4321' }
        });
        /* Ett avbrutet selftest kan ha lämnat kvar kontot – då loggar vi in. */
        if (regB.__status === 409) {
          regB = await call('POST', '/api/auth/login', { body: { name: '__selftest_b__', pin: '4321' } });
        }
        const tokenB = regB.token;
        const beforeA = (await call('GET', '/api/me', { headers: { 'x-token': token2 } })).player;
        const beforeB = (await call('GET', '/api/me', { headers: { 'x-token': tokenB } })).player;

        /* Ett tidigare selftest kan ha lämnat kvar ett bord – städa bort det
           så att testkontona alltid kan öppna ett nytt. */
        const testIds = [beforeA.id, beforeB.id];
        Object.keys(rvbTables()).forEach((id) => {
          const leftover = rvbTables()[id];
          if (leftover && (leftover.seats || []).some((seat) => testIds.includes(seat.playerId))) {
            delete rvbTables()[id];
          }
        });

        const made = await call('POST', '/api/revolver/table', {
          headers: { 'x-token': token2 },
          body: { ante: 25 }
        });
        const tableId = made.table && made.table.id;
        const joined = await call('POST', '/api/revolver/join', {
          headers: { 'x-token': tokenB },
          body: { id: tableId }
        });
        const started = await call('POST', '/api/revolver/start', {
          headers: { 'x-token': token2 },
          body: { id: tableId }
        });
        check(
          'rysk roulette mot varandra: båda lägger insats i kassan',
          made.__status === 200 &&
            joined.__status === 200 &&
            joined.table.pot === 50 &&
            joined.table.seats.length === 2 &&
            started.table.phase === 'playing' &&
            beforeA.balance - 25 === made.balance &&
            beforeB.balance - 25 === joined.balance,
          { kassa: joined.table && joined.table.pot, fas: started.table && started.table.phase }
        );

        const tokens = {};
        tokens[beforeA.id] = token2;
        tokens[beforeB.id] = tokenB;
        let state = started.table;
        let guard = 0;
        while (state && state.phase === 'playing' && guard < 80) {
          guard += 1;
          const current = await call('GET', '/api/revolver/table?id=' + tableId, { headers: { 'x-token': token2 } });
          state = current.table;
          if (!state || state.phase !== 'playing') break;
          const shooter = state.turnPlayerId;
          if (!tokens[shooter]) break;
          const pulled = await call('POST', '/api/revolver/pull', {
            headers: { 'x-token': tokens[shooter] },
            body: { id: tableId }
          });
          if (pulled.__status !== 200) break;
          state = pulled.table;
        }

        const afterA = (await call('GET', '/api/me', { headers: { 'x-token': token2 } })).player;
        const afterB = (await call('GET', '/api/me', { headers: { 'x-token': tokenB } })).player;
        const winnerId = state && state.winner ? state.winner.playerId : null;
        const winnerAfter = winnerId === beforeA.id ? afterA : winnerId === beforeB.id ? afterB : null;
        const loserAfter = winnerId === beforeA.id ? afterB : afterA;
        const loserBefore = winnerId === beforeA.id ? beforeB : beforeA;

        check(
          'rysk roulette mot varandra: en vinner hela kassan',
          !!winnerId &&
            state.phase === 'done' &&
            state.prize === 50 &&
            winnerAfter &&
            winnerAfter.balance === (winnerId === beforeA.id ? beforeA.balance : beforeB.balance) + 25 &&
            loserAfter.balance === loserBefore.balance - 25,
          {
            vinnare: state && state.winner && state.winner.name,
            kassa: state && state.prize,
            klick: state && state.pulls,
            rundor: guard
          }
        );

        if (tableId) delete rvbTables()[tableId];
        Object.keys(rvbTables()).forEach((id) => {
          const leftover = rvbTables()[id];
          if (leftover && (leftover.seats || []).some((seat) => [beforeA.id, beforeB.id].includes(seat.playerId))) {
            delete rvbTables()[id];
          }
        });

        /* Ateljén: mynt köper saker till figuren och rummet. Bara det man
           äger kan användas, och allt köp hamnar i myntloggen. */
        const shop = await call('GET', '/api/atelje', { headers: { 'x-token': token2 } });
        const beforeShop = (await call('GET', '/api/me', { headers: { 'x-token': token2 } })).player;
        const bought = await call('POST', '/api/atelje/buy', {
          headers: { 'x-token': token2 },
          body: { id: 'bow' }
        });
        const boughtAgain = await call('POST', '/api/atelje/buy', {
          headers: { 'x-token': token2 },
          body: { id: 'bow' }
        });
        const lockedBuy = await call('POST', '/api/atelje/buy', {
          headers: { 'x-token': token2 },
          body: { id: 'dragon' }
        });
        check(
          'ateljén: köp drar mynt och allt man äger sparas',
          shop.__status === 200 &&
            Array.isArray(shop.catalog) &&
            shop.catalog.length > 30 &&
            bought.__status === 200 &&
            bought.owned.includes('bow') &&
            bought.balance === beforeShop.balance - 250 &&
            boughtAgain.__status === 409 &&
            lockedBuy.__status === 403 &&
            lockedBuy.locked === true,
          {
            saker: shop.catalog && shop.catalog.length,
            saldo: bought.balance,
            kopia: boughtAgain.__status,
            låst: lockedBuy.__status
          }
        );

        const dressed = await call('POST', '/api/atelje/look', {
          headers: { 'x-token': token2 },
          body: { look: { emblem: 'unicorn', accent: 'bow', color: 'galaxy', room: ['plant'] } }
        });
        const dressedMe = await call('GET', '/api/me', { headers: { 'x-token': token2 } });
        check(
          'ateljén: bara det man äger kan sättas på',
          dressed.__status === 200 &&
            dressed.look.accent === 'bow' &&
            dressed.look.emblem === 'fox' &&
            dressed.look.room.length === 0 &&
            dressedMe.player.look.accent === 'bow',
          { figur: dressed.look && dressed.look.emblem, accent: dressed.look && dressed.look.accent, rum: dressed.look && dressed.look.room.length }
        );

        /* Finns i sjön: två konton vid samma bord. Servern blandar och delar
           korten, och klienten får bara se sin egen hand. */
        Object.keys(finnsTables()).forEach((id) => {
          const leftover = finnsTables()[id];
          if (leftover && (leftover.seats || []).some((seat) => testIds.includes(seat.playerId))) {
            delete finnsTables()[id];
          }
        });
        const finnsMade = await call('POST', '/api/finns/table', {
          headers: { 'x-token': token2 },
          body: { ante: 25 }
        });
        const finnsId = finnsMade.table && finnsMade.table.id;
        const finnsJoin = await call('POST', '/api/finns/join', {
          headers: { 'x-token': tokenB },
          body: { id: finnsId }
        });
        const finnsStart = await call('POST', '/api/finns/start', {
          headers: { 'x-token': token2 },
          body: { id: finnsId }
        });
        const finnsState = finnsStart.table || {};
        check(
          'finns i sjön: korten delas ut och bara den egna handen syns',
          finnsMade.__status === 200 &&
            finnsJoin.__status === 200 &&
            finnsStart.__status === 200 &&
            finnsState.phase === 'playing' &&
            finnsState.pot === 50 &&
            finnsState.you &&
            finnsState.you.hand.length === 7 &&
            finnsState.seaCount === 52 - 14 &&
            finnsState.seats.every((seat) => seat.hand === undefined),
          {
            sjö: finnsState.seaCount,
            hand: finnsState.you && finnsState.you.hand.length,
            kassa: finnsState.pot,
            spelare: finnsState.seats && finnsState.seats.length
          }
        );

        const finnsTurnToken = tokens[finnsState.turnPlayerId];
        const finnsMine = await call('GET', '/api/finns/table?id=' + finnsId, { headers: { 'x-token': finnsTurnToken } });
        const finnsYou = (finnsMine.table && finnsMine.table.you) || {};
        const finnsAsk = await call('POST', '/api/finns/ask', {
          headers: { 'x-token': finnsTurnToken },
          body: { id: finnsId, target: (finnsYou.targets || [])[0], rank: (finnsYou.ranks || [])[0] }
        });
        const finnsAfter = finnsAsk.table || {};
        const finnsCards = (finnsAfter.seats || []).reduce(
          (sum, seat) => sum + seat.cards + seat.bookCount * 4,
          Number(finnsAfter.seaCount) || 0
        );
        check(
          'finns i sjön: ett drag lämnar alla 52 kort på bordet',
          finnsAsk.__status === 200 && finnsAfter.asks === 1 && finnsCards === 52,
          { drag: finnsAfter.asks, kort: finnsCards, fråga: finnsAfter.lastAsk && finnsAfter.lastAsk.rank }
        );

        /* Städa bort testbordet och betala tillbaka insatserna. */
        const finnsLeftover = finnsTables()[finnsId];
        if (finnsLeftover) {
          (finnsLeftover.seats || []).forEach((seat) => {
            const p = db.players[seat.playerId];
            if (p) finnsRefund(p, finnsLeftover.ante);
          });
          delete finnsTables()[finnsId];
          markDirty();
        }

        /* Inpostern om mynt: tre konton på varsin skärm. Servern delar ut
           rollerna, håller ordet borta från inposterna och lägger alla insatser
           i samma kassa. */
        guestC = await call('POST', '/api/guest', { body: { name: '' } });
        let regC = await call('POST', '/api/auth/register', {
          headers: { 'x-token': guestC.token },
          body: { name: '__selftest_c__', pin: '2468' }
        });
        if (regC.__status === 409) {
          regC = await call('POST', '/api/auth/login', { body: { name: '__selftest_c__', pin: '2468' } });
        }
        const tokenC = regC.token;
        const inpoIds = [beforeA.id, beforeB.id, regC.player && regC.player.id].filter(Boolean);
        const inpoTokensByPlayer = { [beforeA.id]: token2, [beforeB.id]: tokenB, [regC.player.id]: tokenC };

        Object.keys(inpTables()).forEach((id) => {
          const leftover = inpTables()[id];
          if (leftover && (leftover.seats || []).some((seat) => inpoIds.includes(seat.playerId))) {
            (leftover.seats || []).forEach((seat) => {
              const p = db.players[seat.playerId];
              if (p) inpRefund(p, leftover.ante);
            });
            delete inpTables()[id];
          }
        });
        markDirty();

        const inpoMade = await call('POST', '/api/inposter/table', {
          headers: { 'x-token': token2 },
          body: { ante: 20 }
        });
        const inpoId = inpoMade.table && inpoMade.table.id;
        const inpoCode = inpoMade.table && inpoMade.table.code;
        const inpoJoinB = await call('POST', '/api/inposter/join', {
          headers: { 'x-token': tokenB },
          body: { code: inpoCode }
        });
        const inpoJoinC = await call('POST', '/api/inposter/join', {
          headers: { 'x-token': tokenC },
          body: { code: inpoCode }
        });
        check(
          'inpostern: en kod samlar alla vid samma bord',
          inpoMade.__status === 200 &&
            /^[A-Z0-9]{4}$/.test(String(inpoCode)) &&
            inpoMade.table.pot === 20 &&
            inpoMade.table.seats.every((seat) => seat.imposter === false) &&
            inpoJoinB.__status === 200 &&
            inpoJoinC.__status === 200 &&
            inpoJoinC.table.pot === 60 &&
            inpoJoinC.table.seats.length === 3,
          { kod: inpoCode, kassa: inpoJoinC.table && inpoJoinC.table.pot, spelare: inpoJoinC.table && inpoJoinC.table.seats.length }
        );

        const inpoStart = await call('POST', '/api/inposter/start', {
          headers: { 'x-token': token2 },
          body: { id: inpoId }
        });
        const inpoStarted = inpoStart.table || {};
        const inpoSeen = {};
        for (const [playerId, tk] of Object.entries({ [beforeA.id]: token2, [beforeB.id]: tokenB, [regC.player.id]: tokenC })) {
          const mine = await call('GET', '/api/inposter/table?id=' + inpoId, { headers: { 'x-token': tk } });
          inpoSeen[playerId] = (mine.table && mine.table.you) || {};
        }
        const inpoRoles = Object.values(inpoSeen);
        const inpoCrew = inpoRoles.filter((you) => !you.isImposter);
        const inpoImp = inpoRoles.filter((you) => you.isImposter);
        check(
          'inpostern: rollerna delas ut – ordet bara till laget',
          inpoStart.__status === 200 &&
            inpoStarted.phase === 'clues' &&
            inpoStarted.pot === 60 &&
            inpoCrew.length === 2 &&
            inpoImp.length === 1 &&
            inpoStarted.imposterCount === 1 &&
            inpoStarted.seats.every((seat) => seat.imposter === false),
          { lag: inpoCrew.length, inposter: inpoImp.length }
        );

        const inpoViewFor = async (playerId) =>
          (await call('GET', '/api/inposter/table?id=' + inpoId, {
            headers: { 'x-token': inpoTokensByPlayer[playerId] }
          })).table || {};
        const inpoCrewSeat = inpoStarted.seats.find((seat) => !(inpoSeen[seat.playerId] || {}).isImposter);
        const inpoImpSeat = inpoStarted.seats.find((seat) => (inpoSeen[seat.playerId] || {}).isImposter);
        const inpoCrewView = await inpoViewFor(inpoCrewSeat.playerId);
        const inpoImpView = await inpoViewFor(inpoImpSeat.playerId);
        check(
          'inpostern: inpostern ser ledtråden men aldrig ordet',
          !!inpoCrewView.word &&
            inpoCrewView.hint === null &&
            inpoImpView.word === null &&
            !!inpoImpView.hint &&
            inpoImpView.hint !== inpoImpView.word,
          { ord: inpoCrewView.word, inposternsOrd: inpoImpView.word, inposternsLedtråd: inpoImpView.hint }
        );

        /* Ledtrådarna tas i tur och ordning: den som inte är på tur nekas. */
        const inpoOutOfTurn = await call('POST', '/api/inposter/clue', {
          headers: { 'x-token': tokenC },
          body: { id: inpoId, text: 'forst' }
        });
        check(
          'inpostern: bara den vars tur är får ge en ledtråd',
          inpoOutOfTurn.__status === 409 && /tur/.test(String((inpoOutOfTurn.error || '') + JSON.stringify(inpoOutOfTurn))),
          { status: inpoOutOfTurn.__status, fel: inpoOutOfTurn.error }
        );

        const inpoClueWords = ['testordett', 'testordtva', 'testordtre'];
        let inpoClueStatus = [];
        let clueIndex = 0;
        for (const tk of [token2, tokenB, tokenC]) {
          const given = await call('POST', '/api/inposter/clue', {
            headers: { 'x-token': tk },
            body: { id: inpoId, text: inpoClueWords[clueIndex] }
          });
          inpoClueStatus.push(given.__status);
          clueIndex += 1;
        }
        const inpoVote = await call('GET', '/api/inposter/table?id=' + inpoId, { headers: { 'x-token': token2 } });
        const inpoVoteView = inpoVote.table || {};
        check(
          'inpostern: alla ledtrådar syns när röstningen börjar',
          inpoClueStatus.every((status) => status === 200) &&
            inpoVoteView.phase === 'vote' &&
            (inpoVoteView.clues || []).length === 3 &&
            inpoVoteView.seats.every((seat) => seat.imposter === false),
          { faser: inpoVoteView.phase, ledtrådar: (inpoVoteView.clues || []).length }
        );

        /* Alla röstar på nästa spelare – ingen på sig själv. */
        const inpoOrder = inpoStarted.seats.map((seat) => seat.playerId);
        const inpoTokens = inpoTokensByPlayer;
        let inpoVoteStatus = [];
        for (let i = 0; i < inpoOrder.length; i += 1) {
          const targetSeat = inpoStarted.seats[(i + 1) % inpoStarted.seats.length];
          const voted = await call('POST', '/api/inposter/vote', {
            headers: { 'x-token': inpoTokens[inpoOrder[i]] },
            body: { id: inpoId, target: targetSeat.index }
          });
          inpoVoteStatus.push(voted.__status);
        }
        let inpoAfterVote = await call('GET', '/api/inposter/table?id=' + inpoId, { headers: { 'x-token': token2 } });
        let inpoAfterVoteView = inpoAfterVote.table || {};
        /* Åkte ingen ut får inposterna gissa – då gissar vi fel med flit. */
        if (inpoAfterVoteView.phase === 'guess') {
          const impSeat = inpoStarted.seats.find((seat) => (inpoSeen[seat.playerId] || {}).isImposter);
          await call('POST', '/api/inposter/guess', {
            headers: { 'x-token': inpoTokens[impSeat.playerId] },
            body: { id: inpoId, word: 'felgissning' }
          });
          inpoAfterVote = await call('GET', '/api/inposter/table?id=' + inpoId, { headers: { 'x-token': token2 } });
          inpoAfterVoteView = inpoAfterVote.table || {};
        }
        const inpoResult = inpoAfterVoteView.result || {};
        const inpoPaid = (inpoResult.payouts || []).reduce((sum, payout) => sum + payout.amount, 0);
        const inpoCrewCount = inpoStarted.seats.length - 1;
        check(
          'inpostern: laget får dubbelt och rollerna avslöjas först då',
          inpoVoteStatus.every((status) => status === 200) &&
            inpoAfterVoteView.phase === 'done' &&
            inpoResult.crewWin === true &&
            inpoPaid === inpoCrewCount * 40 &&
            inpoAfterVoteView.prize === inpoPaid &&
            inpoAfterVoteView.seats.filter((seat) => seat.imposter).length === 1,
          { vinst: inpoPaid, kassa: 60, inposter: inpoAfterVoteView.seats.filter((seat) => seat.imposter).length }
        );

        /* Städa bort testbordet. */
        const inpoLeftover = inpTables()[inpoId];
        if (inpoLeftover) {
          delete inpTables()[inpoId];
          markDirty();
        }

        /* Roulette mot varandra: två spelare satsar på samma hjul och får
           betalt enligt samma fasta odds som ensamspelet. */
        const rubMade = await call('POST', '/api/roulette/table', {
          headers: { 'x-token': token2 },
          body: {}
        });
        const rubId = (rubMade.table && rubMade.table.id) || '';
        const rubJoin = await call('POST', '/api/roulette/join', {
          headers: { 'x-token': tokenB },
          body: { id: rubId }
        });
        check(
          'roulette mot varandra: båda sitter vid samma hjul',
          rubMade.__status === 200 &&
            rubJoin.__status === 200 &&
            rubJoin.table.phase === 'betting' &&
            rubJoin.table.seats.length === 2 &&
            rubJoin.table.pot === 0,
          { spelare: rubJoin.table && rubJoin.table.seats.length, fas: rubJoin.table && rubJoin.table.phase }
        );

        await call('POST', '/api/roulette/bet', {
          headers: { 'x-token': token2 },
          body: { id: rubId, chips: { odd: 20 } }
        });
        const rubLast = await call('POST', '/api/roulette/bet', {
          headers: { 'x-token': tokenB },
          body: { id: rubId, chips: { 'n:7': 20 } }
        });
        const rubView = rubLast.table || {};
        const rubOddSeat = (rubView.seats || []).find((seat) => seat.playerId === beforeA.id) || {};
        const rubSevenSeat = (rubView.seats || []).find((seat) => seat.playerId === beforeB.id) || {};
        const rubNumber = rubView.number;
        const rubWantOdd = rubNumber !== 0 && rubNumber % 2 === 1 ? 40 : 0;
        const rubWantSeven = rubNumber === 7 ? 20 * 45 : 0;
        check(
          'roulette mot varandra: ett nummer för hela bordet och rätt utbetalning',
          rubView.phase === 'result' &&
            rubNumber >= 0 &&
            rubNumber <= 36 &&
            rubOddSeat.payout === rubWantOdd &&
            rubSevenSeat.payout === rubWantSeven,
          { nummer: rubNumber, udda: rubOddSeat.payout, sjua: rubSevenSeat.payout }
        );

        /* Städa bort testbordet – annars ligger det kvar i bordslistan. */
        await call('POST', '/api/roulette/leave', {
          headers: { 'x-token': tokenB },
          body: { id: rubId }
        });
        await call('POST', '/api/roulette/leave', {
          headers: { 'x-token': token2 },
          body: { id: rubId }
        });

        /* Pluggets logg är en egen lista, skild från kasinots. */
        const studyEvent = await call('POST', '/api/study/log', {
          headers: { 'x-token': token2 },
          body: { subject: 'matte', correct: true, coins: 25 }
        });
        const logs = await call('GET', '/api/log', { headers: { 'x-token': token2 } });
        check(
          'pluggets logg sparas för sig',
          studyEvent.__status === 200 &&
            logs.__status === 200 &&
            (logs.study || []).length >= 1 &&
            (logs.today || {}).answers >= 1 &&
            (logs.coins || []).length > 0,
          {
            svar: (logs.study || []).length,
            idag: (logs.today || {}).answers,
            myntrader: (logs.coins || []).length
          }
        );

        /* Roulettens hemliga kontrollpanel. Koden 333333 ska tvinga
           spelarens nästa snurr till förlust – och bara den snurren. */
        const noCode = await call('GET', '/api/roulette/control', {
          headers: { 'x-token': token2 }
        });
        const guestPanel = await call('GET', '/api/roulette/control', {
          body: {},
          headers: { 'x-roulette-code': '333333', 'x-token': (await call('POST', '/api/guest', { body: { name: '' } })).token }
        });
        check(
          'roulette: panelen kräver koden och ett eget konto',
          noCode.__status === 401 && guestPanel.__status === 401,
          { utanKod: noCode.__status, gast: guestPanel.__status }
        );

        const panel = await call('GET', '/api/roulette/control', {
          headers: { 'x-roulette-code': '333333', 'x-token': token2 }
        });
        const rigged = await call('POST', '/api/roulette/control', {
          headers: { 'x-roulette-code': '333333', 'x-token': token2 },
          body: { playerId: guest.player.id, action: 'lose' }
        });
        check(
          'roulette: koden 333333 öppnar panelen',
          panel.__status === 200 && Array.isArray(panel.players) && panel.players.length > 0 && rigged.ok === true,
          { spelare: (panel.players || []).length, tvingad: rigged.name }
        );

        const rigBet = await call('POST', '/api/bet', {
          headers: { 'x-token': token2 },
          body: { game: 'roulette', amount: 25 }
        });
        const cleanBet = await call('POST', '/api/bet', {
          headers: { 'x-token': token2 },
          body: { game: 'roulette', amount: 25 }
        });
        check(
          'roulette: tvingad förlust gäller bara en snurr',
          rigBet.rig === 'lose' && cleanBet.rig === null && cleanBet.__status === 200,
          { forsta: rigBet.rig, andra: cleanBet.rig }
        );

        const sportFeed = await call('GET', '/api/sport/matches', { headers: { 'x-token': token2 } });
        const priced = (sportFeed.matches || []).filter(
          (m) => m.status !== 'finished' && m.markets && m.markets[0].selections.every((x) => x.odds >= 1.01)
        );
        check('fotboll: matcher med odds', sportFeed.source && priced.length > 0, {
          source: sportFeed.source,
          matches: (sportFeed.matches || []).length,
          live: (sportFeed.matches || []).filter((m) => m.live).length
        });

        const ticket =
          priced.find((m) => m.markets[0].selections.some((x) => x.odds >= 1.3 && x.odds <= 8)) || priced[0];
        const sportBalance = (await call('GET', '/api/me', { headers: { 'x-token': token2 } })).player.balance;
        const placed = await call('POST', '/api/sport/bet', {
          headers: { 'x-token': token2 },
          body: { matchId: ticket.id, market: '1x2', selection: 'hemma', amount: 50 }
        });

        // Underhållsläget stänger sportspelen – då hoppar vi över de stegen.
        const closedForMaintenance =
          placed.__status === 403 && /underhåll/i.test(String(placed.error || ''));
        let sportPlaced = false;
        if (closedForMaintenance) {
          steps.push({ name: 'fotboll: spel placeras', ok: true, info: 'hoppas över – underhållsläge på' });
        } else {
          check(
            'fotboll: spel placeras',
            placed.bet && placed.bet.status === 'open' && placed.balance === sportBalance - 50,
            { status: placed.__status, error: placed.error || null, odds: placed.bet && placed.bet.odds, balance: placed.balance }
          );
          sportPlaced = true;
        }

        const mine = await call('GET', '/api/sport/bets', { headers: { 'x-token': token2 } });
        if (sportPlaced) {
          check('fotboll: mina spel listas', mine.bets && mine.bets.length === 1 && mine.open === 1);
        }

        const login = await call('POST', '/api/admin/login', { body: { code: ADMIN_CODE } });
        adminToken = login.adminToken;
        check('admin-inloggning', !!adminToken);

        /* Adminpanelen kan sätta en ny PIN-kod. Saltet byts samtidigt, så den
           gamla koden slutar gälla direkt – samma väg som när en spelare glömt
           sin kod. Testet körs på ett eget engångskonto: en ny inloggning byter
           spelarens session, och huvudkontots token behövs längre fram. */
        const pinAdmin = { headers: { 'x-admin-token': adminToken } };
        const pinName = 'pin' + String(Date.now()).slice(-4);
        const pinGuest = await call('POST', '/api/guest', { body: { name: pinName } });
        const pinId = pinGuest.player && pinGuest.player.id;
        await call('POST', '/api/auth/register', {
          headers: { 'x-token': pinGuest.token },
          body: { name: pinName, pin: '1234' }
        });
        const pinSet = await call('POST', '/api/admin/player', {
          ...pinAdmin,
          body: { id: pinId, action: 'pin', value: '0609' }
        });
        const pinLogin = await call('POST', '/api/auth/login', { body: { name: pinName, pin: '0609' } });
        const pinOld = await call('POST', '/api/auth/login', { body: { name: pinName, pin: '1234' } });
        const pinBad = await call('POST', '/api/admin/player', {
          ...pinAdmin,
          body: { id: pinId, action: 'pin', value: '609' }
        });
        const pinHidden = !JSON.stringify(pinSet).includes('0609');
        check(
          'admin byter PIN-koden',
          pinSet.__status === 200 &&
            pinLogin.__status === 200 &&
            pinOld.__status === 401 &&
            pinBad.__status === 400 &&
            pinHidden,
          { satt: pinSet.__status, ny: pinLogin.__status, gammal: pinOld.__status, kort: pinBad.__status }
        );
        await call('POST', '/api/admin/player', { ...pinAdmin, body: { id: pinId, action: 'delete' } });

        const antiAdmin = await call('GET', '/api/admin/anticheat', { headers: { 'x-admin-token': adminToken } });
        const antiUtanAdmin = await call('GET', '/api/admin/anticheat');
        check(
          'admin ser fuskförsöken – och bara med admin',
          antiAdmin.__status === 200 &&
            antiAdmin.totals &&
            antiAdmin.totals.attempts >= 2 &&
            antiAdmin.flags.some((flag) => flag.playerId === guest.player.id) &&
            antiUtanAdmin.__status === 401,
          { försök: antiAdmin.totals && antiAdmin.totals.attempts, utanAdmin: antiUtanAdmin.__status }
        );

        const overview = await call('GET', '/api/admin/overview', { headers: { 'x-admin-token': adminToken } });
        check('admin ser spelaren', Array.isArray(overview.players) && overview.players.some((p) => p.id === guest.player.id), overview.players.length);

        const seen = overview.players.find((p) => p.id === guest.player.id);
        check('admin ser vinster per spel', seen && seen.gameStats && seen.gameStats.selftest && seen.gameStats.selftest.won === 250, seen && seen.gameStats);
        check('admin summerar per spel', overview.gameTotals && overview.gameTotals.selftest && overview.gameTotals.selftest.won >= 250, overview.gameTotals && overview.gameTotals.selftest);

        const sportAdmin = await call('GET', '/api/admin/sport', { headers: { 'x-admin-token': adminToken } });
        check(
          'admin ser fotbollsspel',
          !!sportAdmin.feed && !!sportAdmin.feed.source && (!sportPlaced || (sportAdmin.open || []).length >= 1),
          { open: sportAdmin.open && sportAdmin.open.length, feed: sportAdmin.feed && sportAdmin.feed.source }
        );
        if (sportPlaced) {
          check(
            'fotboll räknas i vinststatistiken',
            overview.gameTotals && overview.gameTotals.sport && overview.gameTotals.sport.wagered >= 50,
            overview.gameTotals && overview.gameTotals.sport
          );
        }

        const setBal = await call('POST', '/api/admin/player', {
          headers: { 'x-admin-token': adminToken },
          body: { id: guest.player.id, action: 'setBalance', value: 9999 }
        });
        check('admin ändrar saldo', setBal.player && setBal.player.balance === 9999, setBal.player && setBal.player.balance);

        /* Kompensation för vinster som klipptes innan taket togs bort.
           Vi lägger in en sådan vinst på testkontot och betalar bara ut till
           det, så inga riktiga spelare rörs av självtestet. */
        const fakeAt = 1700000000000;
        const compPlayer = db.players[guest.player.id];
        if (compPlayer) {
          compPlayer.log.unshift({
            t: fakeAt,
            kind: 'vinst',
            game: 'slots',
            amount: LEGACY_WIN_CAP,
            balance: compPlayer.balance
          });
          db.transactions.unshift({
            t: fakeAt,
            kind: 'vinst',
            game: 'slots',
            amount: LEGACY_WIN_CAP,
            balance: compPlayer.balance,
            playerId: compPlayer.id,
            playerName: compPlayer.name
          });
        }
        const compPreview = await call(
          'GET',
          '/api/admin/compensation?playerId=' + guest.player.id,
          { headers: { 'x-admin-token': adminToken } }
        );
        check(
          'klippt vinst hittas',
          compPreview.winCount === 1 && compPreview.total === LEGACY_WIN_CAP,
          { vinster: compPreview.winCount, summa: compPreview.total, perVinst: compPreview.perWin }
        );

        const beforeComp = (await call('GET', '/api/me', { headers: { 'x-token': token2 } })).player.balance;
        const compPay = await call('POST', '/api/admin/compensation', {
          headers: { 'x-admin-token': adminToken },
          body: { confirm: true, playerId: guest.player.id }
        });
        const afterComp = (await call('GET', '/api/me', { headers: { 'x-token': token2 } })).player.balance;
        check(
          'kompensation betalas ut',
          compPay.ok === true &&
            compPay.players && compPay.players.length === 1 &&
            afterComp === round2(beforeComp + LEGACY_WIN_CAP),
          { fore: beforeComp, efter: afterComp }
        );

        const compAgain = await call('POST', '/api/admin/compensation', {
          headers: { 'x-admin-token': adminToken },
          body: { confirm: true, playerId: guest.player.id }
        });
        check('samma vinst betalas inte ut två gånger', compAgain.ok === false, compAgain.reason || null);

        /* Paus: spelaren kan plugga men inte spela under pausen. */
        const pause = await call('POST', '/api/admin/player', {
          headers: { 'x-admin-token': adminToken },
          body: { id: guest.player.id, action: 'pause', value: 15 }
        });
        const pauseBet = await call('POST', '/api/bet', {
          headers: { 'x-token': token2 },
          body: { game: 'selftest', amount: 10 }
        });
        const pauseStudy = await call('POST', '/api/study/log', {
          headers: { 'x-token': token2 },
          body: { subject: 'matte', correct: true, coins: 25 }
        });
        const pauseMe = await call('GET', '/api/me', { headers: { 'x-token': token2 } });
        check(
          'admin pausar spelaren',
          pause.player && pause.player.paused === true && pause.player.pausedUntil > now(),
          { minuter: Math.round((pause.player.pausedUntil - now()) / 60000) }
        );
        check(
          'pausad spelare nekas spela men kan plugga',
          pauseBet.__status === 403 && pauseBet.paused === true && pauseStudy.__status === 200,
          { insats: pauseBet.__status, plugg: pauseStudy.__status }
        );
        check(
          'pausen syns i spelarens session',
          pauseMe.__status === 200 && pauseMe.player.paused === true,
          pauseMe.player && pauseMe.player.paused
        );

        const release = await call('POST', '/api/admin/player', {
          headers: { 'x-admin-token': adminToken },
          body: { id: guest.player.id, action: 'pause', value: 0 }
        });
        const afterRelease = await call('POST', '/api/bet', {
          headers: { 'x-token': token2 },
          body: { game: 'selftest', amount: 10 }
        });
        check(
          'släppt paus spelar igen',
          release.player && release.player.paused === false && afterRelease.__status === 200,
          afterRelease.balance
        );

        /* Gåvan till alla: rutten ska kräva admin och ett belopp. Själva
           utdelningen körs aldrig i testet – den rör allas saldon. */
        const giftAnon = await call('POST', '/api/admin/gift', { body: { amount: 100, confirm: true } });
        const giftNoAmount = await call('POST', '/api/admin/gift', {
          headers: { 'x-admin-token': adminToken },
          body: { amount: 0, confirm: true }
        });
        check(
          'gåvan kräver admin och ett belopp',
          giftAnon.__status === 401 && giftNoAmount.__status === 400,
          { utanAdmin: giftAnon.__status, utanBelopp: giftNoAmount.__status }
        );

        /* Snäll dealer: reglaget ska finnas och vara på som standard. */
        const bjSettings = await call('GET', '/api/settings');
        const merciful = bjSettings.settings ? bjSettings.settings.mercifulDealer !== false : false;
        check('snäll dealer är på som standard', merciful, {
          mercifulDealer: bjSettings.settings && bjSettings.settings.mercifulDealer
        });

        /* Topplistan: mest spelmynt först, och spelaren själv ska hittas. */
        const board = await call('GET', '/api/leaderboard', { headers: { 'x-token': token2 } });
        const boardSorted = (board.players || []).every(
          (row, i, arr) => i === 0 || arr[i - 1].balance >= row.balance
        );
        const boardMe = (board.players || []).find((row) => row.me) || board.me;
        check(
          'topplistan sorterar på mest pengar',
          board.__status === 200 && boardSorted && !!boardMe && boardMe.rank >= 1,
          { plats: boardMe && boardMe.rank, antal: board.total, iOmlopp: board.pool }
        );

        /* Gästkonton (spelare utan PIN) kan städas bort i en klump. Här körs
           bara förhandsgranskningen, så inget riktigt gästkonto försvinner. */
        const guestDry = await call('POST', '/api/admin/guests/delete', {
          headers: { 'x-admin-token': adminToken },
          body: { dryRun: true }
        });
        const guestNoAdmin = await call('POST', '/api/admin/guests/delete', { body: { dryRun: true } });
        const guestsNow = Object.values(db.players).filter((p) => p && !p.pinHash).length;
        check(
          'admin kan städa bort gästkonton',
          guestDry.__status === 200 &&
            guestDry.preview === true &&
            guestDry.wouldDelete + guestDry.kept === guestsNow &&
            db.players[guest.player.id] &&
            db.players[guest.player.id].pinHash &&
            guestNoAdmin.__status === 401,
          { skulleBort: guestDry.wouldDelete, sparas: guestDry.kept, utanAdmin: guestNoAdmin.__status }
        );

        const ban = await call('POST', '/api/admin/player', {
          headers: { 'x-admin-token': adminToken },
          body: { id: guest.player.id, action: 'ban', value: true }
        });
        check('admin stänger av', ban.player && ban.player.banned === true);

        const blocked = await call('GET', '/api/me', { headers: { 'x-token': token2 } });
        check('avstängd nekas', blocked.__status === 403, blocked.__status);

        const del = await call('POST', '/api/admin/player', {
          headers: { 'x-admin-token': adminToken },
          body: { id: guest.player.id, action: 'delete' }
        });
        check('admin raderar', del.deleted === true);

        // Självtestet ska inte lämna spår i utbetalningsliggaren.
        db.payouts.runs = db.payouts.runs.filter((r) => r.at !== (compPay.run && compPay.run.at));
        db.payouts.keys = db.payouts.keys.filter((k) => !k.startsWith(guest.player.id + ':'));
      } catch (err) {
        failed = err.message;
      } finally {
        // Städa bort allt testdata.
        if (guest && guest.player && db.players[guest.player.id]) delete db.players[guest.player.id];
        if (guest && guest.player) {
          db.transactions = db.transactions.filter((t) => t.playerId !== guest.player.id);
          db.sportBets = db.sportBets.filter((b) => b.playerId !== guest.player.id);
        }
        if (guestB && guestB.player && db.players[guestB.player.id]) delete db.players[guestB.player.id];
        if (guestB && guestB.player) {
          db.transactions = db.transactions.filter((t) => t.playerId !== guestB.player.id);
        }
        /* Inga testbord får ligga kvar. */
        Object.keys(rvbTables()).forEach((id) => {
          const leftover = rvbTables()[id];
          const testIds = [guest && guest.player && guest.player.id, guestB && guestB.player && guestB.player.id];
          if (leftover && (leftover.seats || []).some((seat) => testIds.includes(seat.playerId))) {
            delete rvbTables()[id];
          }
        });
        if (adminToken) delete db.adminSessions[adminToken];
        delete db.settings.__probe;
        markDirty();
      }

      json(res, failed ? 500 : 200, {
        ok: !failed,
        failed,
        steps,
        ms: now() - started,
        players: Object.keys(db.players).length,
        maintenance: !!db.settings.maintenance,
        storage: 'cloud'
      });
    },
  };

  /* Alla förfrågningar delar samma db-objekt i minnet. Kör dem en i taget så
     att två samtidiga anrop inte kan skriva över varandras ändringar. */
  let queue = Promise.resolve();

  function handle(req, res, url) {
    const run = queue.then(() => handleOne(req, res, url));
    queue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  async function handleOne(req, res, url) {
    const pathname = url.pathname.replace(/\/+$/, '') || '/api';
    const key = req.method + ' ' + pathname;
    const handler = routes[key];

    /* Hela databasen läses och skrivs som en klump. Om en annan förfrågan
       hinner spara emellanåt får vi en skrivkonflikt – då läser vi om och
       kör om förfrågan med färska siffror i stället för att skriva tillbaka
       en gammal kopia (som skulle kunna sudda en annan spelares vinst eller
       en adminändring). */
    const MAX_ATTEMPTS = 5;
    /* Liten, slumpad paus mellan försöken så att två samtidiga förfrågningar
       inte krockar igen direkt. */
    const backoff = (attempt) => new Promise((r) => setTimeout(r, 25 * attempt + Math.random() * 60));
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      // Svaret buffras så att en skrivning hinner sparas innan klienten får svar.
      const out = createBuffer();

      /* Snabbspår: dessa två svar kan ges utan att läsa databasen alls. */
      if ((key === 'GET /api/settings' || key === 'GET /api/health') && snapshotFresh()) {
        if (key === 'GET /api/health') json(out, 200, { ok: true, players: snapshot.players });
        else json(out, 200, { settings: snapshot.settings, version: snapshot.version });
        out.flush(res);
        return;
      }

      try {
        db = normalizeDb(await loadDb());
      } catch (err) {
        console.error('Kunde inte läsa databasen:', err);
        json(out, 503, { error: 'Databasen är inte tillgänglig', detail: String(err.message || err) });
        out.flush(res);
        return;
      }
      dirty = false;
      if (raiseStakeCeiling(db)) dirty = true;
      rememberSnapshot();

      if (!handler) {
        json(out, 404, { error: 'Okänd endpoint: ' + key });
        out.flush(res);
        return;
      }

      try {
        await handler(req, out, url);
      } catch (err) {
        console.error('Serverfel:', err);
        if (!out.headersSent) json(out, 500, { error: 'Serverfel: ' + err.message });
        else out.end();
      }

      if (dirty) {
        try {
          await saveDb(db);
          dirty = false;
          rememberSnapshot();
        } catch (err) {
          if (err && err.conflict && attempt < MAX_ATTEMPTS) {
            console.warn(`Skrivkonflikt på ${key} – försök ${attempt} av ${MAX_ATTEMPTS}, läser om och kör igen`);
            await backoff(attempt);
            continue;
          }
          console.error('Kunde inte spara databasen:', err);
          const fail = createBuffer();
          json(fail, 503, {
            error: 'Kunde inte spara ändringen – försök igen',
            retry: true
          });
          fail.flush(res);
          return;
        }
      }

      if (!out.headersSent) json(out, 200, { ok: true });
      out.flush(res);
      return;
    }
  }

  return { handle };
}

module.exports = { createApi, normalizeDb, DEFAULT_SETTINGS, cleanName, readBody, json };
