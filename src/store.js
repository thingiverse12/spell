// Small preference store. Everything stays in this browser.

const KEY = 'naratv-prefs-v1';

const DEFAULTS = {
  country: 'SE',
  gender: 'annat',
  want: 'alla',
  name: '',
  acceptedRules: false,
  muted: false,
  cameraOff: false,
};

export function loadPrefs() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULTS };
    return { ...DEFAULTS, ...parsed };
  } catch {
    return { ...DEFAULTS };
  }
}

export function savePrefs(prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    /* private mode, full disk – not worth breaking the app over */
  }
}

export function clearPrefs() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
