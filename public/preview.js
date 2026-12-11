const select = (id) => document.getElementById(id);
const show = (id, value) => {
  if (!value) return;
  select(id).textContent = value;
  select(id).hidden = false;
};

async function setupPreview() {
  const response = await fetch(location.pathname.replace(/\/$/, '') + '/data');
  if (!response.ok) throw new Error('Демо недоступно.');
  const demo = await response.json();
  document.title = demo.name + ' · Предпросмотр';
  show('demo-name', demo.name);
  show('demo-location', [demo.city, demo.address, demo.phone].filter(Boolean).join(' · '));
  show('demo-description', demo.description);
  const booking = select('booking');
  const form = booking.querySelector('form');
  if (demo.services.length) {
    const menu = form.elements.service;
    const list = select('services').querySelector('ul');
    for (const service of demo.services) {
      const item = document.createElement('li');
      item.textContent = service;
      list.append(item);
      menu.add(new Option(service, service));
    }
    select('service-field').hidden = false;
    select('services').hidden = false;
  }
  const now = new Date();
  const localDate = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  form.elements.date.min = localDate;
  booking.hidden = false;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const options = { day: 'numeric', month: 'long', year: 'numeric' };
    const date = new Intl.DateTimeFormat('ru', options).format(new Date(form.elements.date.value + 'T12:00'));
    show('booking-result', 'Тестовая запись: ' + date + ' в ' + form.elements.time.value + '.');
  });
}
setupPreview().catch(() => show('preview-error', 'Демо не удалось загрузить. Проверь, что ссылка действует.'));
