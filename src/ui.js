// Small DOM helpers: element builder, bottom sheet, toast, number format.

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === false || value == null) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key === 'style') node.setAttribute('style', value);
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

export const formatCount = (n) => {
  const value = Number(n);
  if (!Number.isFinite(value) || value < 0) return '0';
  return value.toLocaleString('sv-SE');
};

let toastTimer = 0;
export function toast(text, ms = 2600) {
  const node = $('#toast');
  if (!node) return;
  node.textContent = text;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), ms);
}

const sheet = () => $('#sheet');
const backdrop = () => $('#sheetBackdrop');

export function isSheetOpen() {
  return Boolean(sheet() && !sheet().hidden);
}

export function closeSheet() {
  const node = sheet();
  const back = backdrop();
  if (node) node.hidden = true;
  if (back) back.hidden = true;
  document.body.classList.remove('sheet-open');
}

export function openSheet(title, build) {
  const node = sheet();
  const back = backdrop();
  if (!node || !back) return;
  $('#sheetTitle').textContent = title;
  const body = $('#sheetBody');
  body.replaceChildren();
  build?.(body, closeSheet);
  node.hidden = false;
  back.hidden = false;
  document.body.classList.add('sheet-open');
  node.scrollTop = 0;
  body.scrollTop = 0;
}

// Backdrop click + Escape close any sheet.
export function bindSheetDismiss() {
  backdrop()?.addEventListener('click', closeSheet);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isSheetOpen()) {
      event.stopPropagation();
      closeSheet();
    }
  });
}
