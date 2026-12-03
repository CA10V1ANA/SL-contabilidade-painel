import { icon } from './icons.js';

const tones = {
  success: ['circle-check', 'green'],
  error: ['circle-x', 'red'],
  warning: ['circle-alert', 'amber'],
  info: ['info', 'neutral'],
};

let dismissCurrent;

/**
 * Show the latest result above the current screen without taking focus.
 * @param {string} message
 * @param {'success'|'error'|'warning'|'info'} [tone]
 */
export function notifyAction(message, tone = 'success') {
  if (!message.trim()) return;
  dismissCurrent?.(true);

  const [name, color] = tones[tone];
  const toast = document.createElement('div');
  const autoDismiss = tone === 'success' || tone === 'info';
  const popover = typeof toast.showPopover === 'function';
  let timer;
  let priorFocus;
  let active = true;
  toast.className = 'action-feedback';
  toast.dataset.tone = tone;
  if (popover) toast.setAttribute('popover', 'manual');
  toast.innerHTML = `
    <span class="action-feedback-icon notification-icon-${color}" aria-hidden="true">${icon(name, 18)}</span>
    <p class="action-feedback-copy" role="${tone === 'error' ? 'alert' : 'status'}" aria-atomic="true"></p>
    <button class="icon-button action-feedback-close" type="button" aria-label="Fechar mensagem">${icon('x', 18)}</button>`;

  function place() {
    const parent = [...document.querySelectorAll('dialog:modal')].at(-1) ?? document.body;
    if (toast.parentElement === parent && toast.isConnected) return;
    parent.append(toast);
    if (popover && !toast.matches(':popover-open')) toast.showPopover();
  }

  const observer = new MutationObserver(changes => {
    if (!toast.isConnected || changes.some(change => change.target instanceof HTMLDialogElement)) place();
  });

  function dismiss(restoreFocus = false) {
    active = false;
    clearTimeout(timer);
    observer.disconnect();
    const focused = toast.contains(document.activeElement);
    toast.remove();
    dismissCurrent = undefined;
    if (restoreFocus && focused && priorFocus?.isConnected) priorFocus.focus({ preventScroll: true });
  }

  function schedule() {
    clearTimeout(timer);
    if (autoDismiss && !toast.matches(':hover') && !toast.contains(document.activeElement)) {
      timer = setTimeout(dismiss, 6500);
    }
  }

  toast.querySelector('button').addEventListener('click', () => dismiss(true));
  toast.addEventListener('pointerenter', () => clearTimeout(timer));
  toast.addEventListener('pointerleave', schedule);
  toast.addEventListener('focusin', event => {
    if (event.relatedTarget instanceof HTMLElement && !toast.contains(event.relatedTarget)) priorFocus = event.relatedTarget;
    clearTimeout(timer);
  });
  toast.addEventListener('focusout', () => queueMicrotask(() => { if (active) schedule(); }));
  place();
  observer.observe(document.body, { childList: true, attributes: true, attributeFilter: ['open'], subtree: true });
  dismissCurrent = dismiss;
  requestAnimationFrame(() => {
    if (active) toast.querySelector('p').textContent = message;
  });
  schedule();
}
