// Подключение к настоящим формам сайта:
// <script type="module">import { connect } from '/leads/form.js'; connect('#call', 'call', 'https://leads.example/api/leads')</script>
import { capture } from './attribution.js';

const visit = capture(location.href, document.referrer, localStorage);

export function connect(selector, form, url) {
  const el = document.querySelector(selector);
  let eventId = crypto.randomUUID();
  el.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(el);
    const body = JSON.stringify({ eventId, form, name: f.get('name'), phone: f.get('phone'), text: f.get('text'), page: location.href, landing: visit?.landing, referrer: visit?.referrer, tags: visit?.tags });
    // Номер события меняется только после успеха, поэтому повтор при плохой связи не создаёт вторую заявку.
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    const r = await res.json();
    if (!res.ok) throw new Error(r.error);
    eventId = crypto.randomUUID();
    el.dispatchEvent(new CustomEvent('lead-sent', { detail: r }));
  });
}
