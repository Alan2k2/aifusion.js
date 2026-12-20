const statusEl = document.getElementById('status');
const btn = document.getElementById('ping-btn');

let count = 0;
if (statusEl) {
  statusEl.textContent = 'aifusion.js frontend module ready.';
}

btn?.addEventListener('click', () => {
  count += 1;
  if (statusEl) {
    statusEl.textContent = `Client action triggered (${count}x) — CSP & live reload active.`;
  }
});
