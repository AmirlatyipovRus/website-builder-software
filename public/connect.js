(() => {
  const script = document.currentScript;
  const token = new URLSearchParams(location.search).get('demo');
  if (!token || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(token)) return;
  const apiBase = new URL('./', script.src);

  function render(demo) {
    const fields = ['name', 'address', 'city', 'description', 'phone', 'category', 'services'];
    for (const element of document.querySelectorAll('[data-demo-field]')) {
      const field = element.dataset.demoField;
      if (!fields.includes(field)) continue;
      const value = demo[field];
      if (field === 'services') {
        element.replaceChildren(...value.map((service) => {
          const item = document.createElement('li');
          item.textContent = service;
          return item;
        }));
      } else {
        element.textContent = value;
        if (field === 'phone' && element instanceof HTMLAnchorElement) {
          if (value) element.href = 'tel:' + value.replace(/[^\d+]/g, '');
          else element.removeAttribute('href');
        }
      }
      element.hidden = !value.length;
    }
    document.title = demo.name;
    document.querySelectorAll('[data-demo-state="ready"]').forEach((el) => { el.hidden = false; });
    document.dispatchEvent(new CustomEvent('catalog-demo-ready', { detail: demo }));
  }

  function showError() {
    document.querySelectorAll('[data-demo-state="error"]').forEach((el) => { el.hidden = false; });
  }

  fetch(new URL('demo/' + token + '/data', apiBase), { credentials: 'omit' })
    .then((response) => {
      if (!response.ok) throw new Error('Демо недоступно.');
      return response.json();
    })
    .then(render)
    .catch(showError);
})();
