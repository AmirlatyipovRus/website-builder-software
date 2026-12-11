const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const f = new Intl.NumberFormat('ru');
const rating = new Intl.NumberFormat('ru', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const icon = (name, size = 17) => `<img src="./icons/${name}.svg" width="${size}" height="${size}" alt="">`;
const tierLabels = { 'no-site': 'Без сайта', tier1: 'Tier 1 · редизайн', tier2: 'Tier 2 · есть сайт', tier3: 'Tier 3 · нет контактов', unknown: 'На проверку' };
const grid = $('#company-grid');
const state = { settings: {}, dataset: '', tier: 'all', page: 1, q: '', sort: 'priority', scope: {}, generation: 0 };
const providerForm = $('#provider-search');
const companyDialog = $('#company-dialog');
let currentCompany;
let companyRequest = 0;
let searchRunning = false;
let stopRequested = false;
let nextPageLoading = false;

async function api(path, options = {}) {
  const response = await fetch('./api' + path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Запрос не выполнен. Обнови страницу и попробуй ещё раз.');
  return data;
}

function request(method, body) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

function status(element, message, error = false) {
  element.textContent = message;
  element.classList.toggle('error', error);
  element.hidden = !message;
}

function showToast(message) {
  const element = $('#toast');
  status(element, message);
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => { element.hidden = true; }, 4500);
}

async function copyText(input) {
  try {
    await navigator.clipboard.writeText(input.value);
  } catch {
    input.focus();
    input.select();
    if (!document.execCommand('copy')) throw new Error('Текст выделен. Скопируй его сочетанием клавиш.');
  }
}

function buttonBusy(button, busy, label) {
  if (busy) {
    button.dataset.idle = button.innerHTML;
    button.disabled = true;
    button.textContent = label;
  } else {
    if (button.dataset.idle) button.innerHTML = button.dataset.idle;
    button.disabled = false;
  }
}

function externalLink(url, label, css = '') {
  return `<a class="${css}" href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(label)}</a>`;
}

function card(company) {
  const needsCheck = company.tier === 'unknown';
  const address = [company.city, company.address].filter(Boolean).join(' · ');
  const knownRating = company.rating == null ? '—' : rating.format(company.rating);
  const reviews = company.reviews == null ? '' : `${f.format(company.reviews)} отз.`;
  const phone = company.phones[0];
  const channels = [];
  if (phone) {
    const phoneLink = 'tel:' + phone.replace(/[^\d+]/g, '');
    channels.push(company.source === 'sample' ? `<span class="channel">${escape(phone)}</span>`
      : `<a class="channel" href="${phoneLink}">${escape(phone)}</a>`);
  }
  for (const social of company.social.slice(0, 3)) {
    channels.push(company.source === 'sample' ? `<span class="channel">${escape(social.label)}</span>`
      : externalLink(social.url, social.label, 'channel'));
  }
  if (company.websites.length) channels.push(externalLink(company.websites[0], 'Сайт', 'channel'));
  if (!channels.length && company.emails.length) channels.push('<span class="channel">Эл. почта</span>');
  if (!channels.length) channels.push(`<span class="channel muted">${company.siteKnown ? 'Связь не указана' : 'Контакты требуют проверки'}</span>`);
  return `<article class="company" data-company-id="${company.id}">
    <div class="card-top"><span class="tag ${company.tier}">${tierLabels[company.tier]}</span>${company.sourceUrl ? externalLink(company.sourceUrl, '2ГИС ↗', 'card-index') : ''}</div>
    <h3>${escape(company.name)}</h3>
    <p class="company-location">${escape(address || company.category || 'Адрес не указан')}</p>
    <div class="scoreline">
      <div><small>Рейтинг 2ГИС</small><div class="scorevalue">${icon('star', 15)} ${knownRating} <span>${reviews}</span></div></div>
      <div><small>Приоритет</small><div class="scorevalue priority">${company.priority == null ? '—' : company.priority + ' <span>/ 100</span>'}</div></div>
    </div>
    <div class="channels">${channels.join('')}</div>
    <div class="card-actions">
      <button class="button secondary" type="button" data-company="${company.id}" data-mode="${needsCheck ? 'check' : 'demo'}">${icon(needsCheck ? 'clipboard-check' : company.hasDemo ? 'file-text' : 'layout-template', 16)} ${needsCheck ? 'Проверить' : company.hasDemo ? 'Демо и предложение' : 'Создать демо'}</button>
      ${needsCheck && !company.hasDemo ? '' : `<button class="icon-button" type="button" data-company="${company.id}" data-mode="${needsCheck ? 'demo' : 'check'}" aria-label="${needsCheck ? 'Открыть демо компании' : 'Проверить данные компании'} ${escape(company.name)}">${icon(needsCheck ? 'file-text' : 'square-pen', 18)}</button>`}
    </div>
  </article>`;
}

function renderScope() {
  const element = $('#active-scope');
  const label = [state.scope.city, state.scope.category].filter(Boolean).join(' · ');
  element.hidden = !label;
  element.replaceChildren();
  if (!label) return;
  const text = document.createElement('span');
  text.textContent = label;
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'text-button';
  remove.textContent = 'Показать весь каталог';
  remove.addEventListener('click', () => { state.scope = {}; reload(); });
  element.append(text, remove);
}

async function loadCompanies(append = false) {
  const generation = state.generation;
  const params = new URLSearchParams({ page: state.page, q: state.q, sort: state.sort, tier: state.tier, dataset: state.dataset, ...state.scope });
  if (!append) {
    $('#pagination').hidden = true;
    $('#catalog-status').textContent = 'Загружаем карточки…';
    $('#catalog-status').hidden = grid.children.length > 0;
  }
  try {
    const result = await api('/companies?' + params);
    if (generation !== state.generation) return;
    if (!append) grid.replaceChildren();
    grid.insertAdjacentHTML('beforeend', result.items.map(card).join(''));
    $('#pagination').hidden = !result.more;
    $('#catalog-status').hidden = grid.children.length > 0;
    $('#catalog-status').textContent = result.realCount || result.sampleCount
      ? state.tier === 'unknown' && !state.q
        ? 'В этой выборке нет карточек на проверку.'
        : 'По выбранным условиям карточек нет. Измени фильтры.'
      : 'Найди компании через 2ГИС или загрузи выгрузку.';
    for (const button of $$('[data-tier]')) {
      const key = button.dataset.tier;
      button.setAttribute('aria-pressed', String(key === state.tier));
      $('span', button).textContent = f.format(result.counts[key] ?? 0);
    }
    const isSample = result.selected === 'sample';
    $('#dataset-label').hidden = !isSample;
    const switcher = $('#switch-dataset');
    switcher.hidden = !result.sampleCount;
    switcher.dataset.target = isSample ? 'real' : 'sample';
    switcher.textContent = isSample ? 'Мои компании' : 'Учебные карточки';
    renderScope();
  } catch (error) {
    if (generation !== state.generation) return;
    if (append) state.page--;
    $('#catalog-status').textContent = error.message;
    $('#catalog-status').hidden = false;
  }
}

function reload() {
  state.generation++;
  state.page = 1;
  return loadCompanies();
}

function selectTier(tier) {
  if (tier === 'unknown') {
    state.sort = 'reputation';
  } else if (state.tier === 'unknown' && state.sort === 'reputation') {
    state.sort = 'priority';
  }
  $('#sort').value = state.sort;
  state.tier = tier;
}

async function loadMore() {
  if (nextPageLoading || $('#pagination').hidden) return;
  nextPageLoading = true;
  const button = $('#load-more');
  buttonBusy(button, true, 'Загружаем…');
  state.page++;
  try {
    await loadCompanies(true);
  } finally {
    buttonBusy(button, false);
    nextPageLoading = false;
  }
}
$('#load-more').addEventListener('click', loadMore);
if ('IntersectionObserver' in window) {
  new IntersectionObserver(([entry]) => { if (entry.isIntersecting) loadMore(); }, { rootMargin: '40px' }).observe($('#pagination'));
}
$('#tiers').addEventListener('click', (event) => {
  const button = event.target.closest('[data-tier]');
  if (!button || state.tier === button.dataset.tier) return;
  selectTier(button.dataset.tier);
  reload();
});
$('#switch-dataset').addEventListener('click', (event) => {
  state.dataset = event.currentTarget.dataset.target;
  state.scope = {};
  selectTier('all');
  reload();
});
$('#sort').addEventListener('change', (event) => { state.sort = event.target.value; reload(); });
let queryTimer;
$('#list-search').addEventListener('input', (event) => {
  clearTimeout(queryTimer);
  queryTimer = setTimeout(() => { state.q = event.target.value; reload(); }, 180);
});

function setConnection() {
  const connection = $('#connection');
  connection.hidden = false;
  connection.classList.toggle('ready', state.settings.keyConfigured);
  connection.textContent = state.settings.keyConfigured ? 'Ключ указан' : 'Подключить API';
}

function openSettings() {
  const dialog = $('#settings-dialog');
  const form = $('#settings-form');
  form.reset();
  for (const field of ['portfolioUrl', 'templateUrl']) form.elements[field].value = state.settings[field] || '';
  $('#key-hint').textContent = state.settings.keyConfigured
    ? 'Ключ сохранён на сервере. Заполни поле, если нужно его обновить.'
    : 'В ключе нужны Places API, Regions API и доступ к контактам.';
  $('#deployment-hint').textContent = state.settings.publicBase
    ? 'Публичный адрес: ' + state.settings.publicBase
    : 'Кабинет запущен локально. Для ссылок, которые откроются у клиента, понадобится публичный адрес приложения.';
  const code = $('#connection-code');
  code.hidden = !state.settings.publicBase;
  if (!code.hidden) $('#embed-code').value = '<script src="' + state.settings.publicBase + '/connect.js" defer></script>';
  status($('.form-status', form), '');
  if (!dialog.open) dialog.showModal();
}

function openImport() {
  const dialog = $('#import-dialog');
  const form = $('#import-form');
  form.reset();
  for (const field of ['city', 'category']) form.elements[field].value = providerForm.elements[field].value;
  status($('.form-status', form), '');
  dialog.showModal();
}

document.addEventListener('click', (event) => {
  const action = event.target.closest('[data-open]');
  if (action?.dataset.open === 'settings') openSettings();
  if (action?.dataset.open === 'import') openImport();
  const close = event.target.closest('[data-close]');
  if (close) close.closest('dialog').close();
});

$('#settings-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  const button = event.submitter;
  buttonBusy(button, true, 'Сохраняем…');
  const result = $('.form-status', form);
  try {
    state.settings = await api('/settings', request('PUT', Object.fromEntries(new FormData(form))));
    setConnection();
    $('#settings-dialog').close();
    if (companyDialog.open && currentCompany) renderCompany(currentCompany);
    showToast('Настройки сохранены.');
  } catch (error) {
    status(result, error.message, true);
  } finally {
    buttonBusy(button, false);
  }
});
$('#copy-integration').addEventListener('click', async () => {
  const result = $('.form-status', $('#settings-form'));
  try {
    await copyText($('#embed-code'));
    status(result, 'Скрипт скопирован.');
  } catch (error) {
    status(result, error.message, true);
  }
});

$('#import-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  const data = new FormData(form);
  const file = data.get('file');
  const query = new URLSearchParams({ filename: file.name, city: data.get('city'), category: data.get('category') });
  const button = event.submitter;
  buttonBusy(button, true, 'Импортируем…');
  const result = $('.form-status', form);
  try {
    const imported = await api('/import?' + query, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
    state.dataset = 'real';
    selectTier('all');
    state.scope = {};
    $('#import-dialog').close();
    await reload();
    showToast(`Добавлено: ${imported.added}. Обновлено: ${imported.updated}.${imported.skipped ? ' Пропущено: ' + imported.skipped + '.' : ''}`);
  } catch (error) {
    status(result, error.message, true);
  } finally {
    buttonBusy(button, false);
  }
});

$('#stop-search').addEventListener('click', () => {
  stopRequested = true;
  $('#stop-search').disabled = true;
  status($('#search-status'), 'Завершаем текущую страницу…');
});
providerForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (searchRunning) return;
  if (!state.settings.keyConfigured) return openSettings();
  const data = new FormData(providerForm);
  const city = data.get('city').trim();
  const category = data.get('category').trim();
  const depth = data.get('depth') === 'all' ? Infinity : Number(data.get('depth'));
  const button = event.submitter;
  const result = $('#search-status');
  const stop = $('#stop-search');
  buttonBusy(button, true, 'Ищем…');
  stop.hidden = false;
  stop.disabled = false;
  searchRunning = true;
  stopRequested = false;
  let found = 0, added = 0, updated = 0, contactsAvailable = true, scopeType, limited;
  status(result, 'Запрашиваем первую страницу 2ГИС…');
  try {
    for (let page = 1; !stopRequested && found < depth; page++) {
      const response = await api('/search', request('POST', { city, category, page }));
      found += response.found;
      added += response.added;
      updated += response.updated;
      scopeType = response.scope;
      limited = response.limited;
      contactsAvailable &&= response.contactsAvailable;
      if (page === 1) {
        state.dataset = 'real';
        state.scope = { city, category };
        selectTier(response.contactsAvailable ? 'all' : 'unknown');
      }
      status(result, `Обработано карточек: ${found}.`);
      await reload();
      if (!response.more) break;
    }
    const summary = found ? `Добавлено: ${added}. Обновлено: ${updated}.` : 'По этому запросу 2ГИС ничего не нашёл.';
    status(result, [
      stopRequested ? 'Поиск остановлен.' : '', summary,
      contactsAvailable ? '' : 'Контакты можно уточнить в разделе «На проверку».',
      limited ? 'Достигнут предел страниц для этого ключа.' : '',
      scopeType === 'query' && found ? 'Поиск по тексту категории.' : '',
    ].filter(Boolean).join(' '));
  } catch (error) {
    status(result, (found ? `Уже сохранено карточек: ${found}. ` : '') + error.message, true);
  } finally {
    buttonBusy(button, false);
    stop.hidden = true;
    searchRunning = false;
  }
});

function demoData(company) {
  return {
    name: company.name, address: company.address, city: company.city, category: company.category,
    phone: company.phones[0] || '', description: company.description, services: company.services,
  };
}

function proposal(company, demo, url) {
  const work = company.websites.length ? 'обновить сайт' : 'сделать сайт';
  const siteName = /авто/i.test(demo.category) ? 'вашего автосервиса' : 'вашей компании';
  const list = demo.services.length ? 'посмотреть услуги и ' : '';
  return `Здравствуйте! Я занимаюсь разработкой сайтов и подготовил демо для «${demo.name}».

Предлагаю ${work} для ${siteName}. На нём клиенты смогут ${list}записаться онлайн. В рабочей версии настрою запись под ваш график.

Демо — ${url}
Мои работы — ${state.settings.portfolioUrl || '[добавь ссылку на портфолио в настройках]'}

Если вам подходит такой вариант, пришлю стоимость и сроки запуска.`;
}

function demoLink(demo) {
  const base = demo.public ? state.settings.publicBase + '/' : window.location.href;
  return new URL('demo/' + demo.token, base).href;
}

function renderCompany(entry) {
  if (currentCompany !== entry || !companyDialog.open) return;
  const { company, demo } = entry;
  $('#company-dialog-title').textContent = company.name;
  const details = [];
  for (const phone of company.phones) {
    details.push(company.source === 'sample' ? `<span>${escape(phone)}</span>` : `<a href="tel:${phone.replace(/[^\d+]/g, '')}">${escape(phone)}</a>`);
  }
  for (const site of company.websites) details.push(externalLink(site, new URL(site).hostname));
  for (const social of company.social) details.push(company.source === 'sample' ? `<span>${escape(social.label)}</span>` : externalLink(social.url, social.label));
  for (const email of company.emails) details.push(`<a href="mailto:${escape(email)}">${escape(email)}</a>`);
  const websiteStatus = company.websiteStatus ?? (company.websites.length ? 'present' : company.siteKnown ? 'absent' : 'unknown');
  const fields = demo || demoData(company);
  const mayPublish = state.settings.publicBase && company.source !== 'sample';
  const verdict = company.websites.length ? `<label>Оценка сайта<select id="site-verdict">
    <option value="pending" ${company.siteVerdict === 'pending' ? 'selected' : ''}>Нужно посмотреть</option>
    <option value="redesign" ${company.siteVerdict === 'redesign' ? 'selected' : ''}>Предложить редизайн · Tier 1</option>
    <option value="ok" ${company.siteVerdict === 'ok' ? 'selected' : ''}>Сайт выглядит нормально · Tier 2</option>
    </select></label>` : '';
  const url = demo ? demoLink(demo) : '';
  const offer = demo ? `<section class="section-stack" aria-labelledby="message-title">
      <h3 id="message-title">Предложение для Telegram</h3>
      <label><span class="sr-only">Текст предложения</span><textarea rows="9" id="offer-text">${escape(proposal(company, demo, url))}</textarea></label>
      <div class="copy-row">
        <button type="button" class="button primary" id="copy-offer" ${state.settings.portfolioUrl ? '' : 'disabled'}>${icon('copy')} Скопировать сообщение</button>
        ${externalLink(url, demo.public ? 'Открыть демо' : 'Открыть предпросмотр', 'button secondary')}
        ${state.settings.portfolioUrl ? '' : '<button type="button" class="text-button" data-open="settings">Добавить портфолио</button>'}
      </div>
      ${demo.public ? '' : '<p class="hint">В тексте пока ссылка на предпросмотр для тебя. Для отправки клиенту опубликуй демо.</p>'}
      <p class="form-status" role="status" id="offer-status" hidden></p>
    </section>` : '';
  $('#company-content').innerHTML = `
    <div class="section-stack">
      <div class="company-details">${details.join(' ')}${details.length ? '' : '<span>Контакты не указаны</span>'}</div>
      ${verdict}
      <p class="form-status" role="status" id="company-status" hidden></p>
    </div>
    <details class="section-stack check-section" ${entry.showCheck ? 'open' : ''}>
      <summary>Проверка сайта и контактов</summary>
      <form id="company-check">
        ${company.sourceUrl ? `<div>${externalLink(company.sourceUrl, 'Открыть карточку 2ГИС', 'button secondary')}</div>` : ''}
        <label>Сайт компании<select name="websiteStatus">
          <option value="unknown" ${websiteStatus === 'unknown' ? 'selected' : ''}>Ещё не проверил</option>
          <option value="absent" ${websiteStatus === 'absent' ? 'selected' : ''}>Сайт не найден</option>
          <option value="present" ${websiteStatus === 'present' ? 'selected' : ''}>Сайт найден</option>
        </select></label>
        <label data-websites ${websiteStatus === 'present' ? '' : 'hidden'}>Адрес сайта<textarea name="websites" rows="2" maxlength="4000" ${websiteStatus === 'present' ? 'required' : 'disabled'}>${escape(company.websites.join('\n'))}</textarea></label>
        <div class="field-pair">
          <label>Телефоны<textarea name="phones" rows="2" maxlength="4000" placeholder="По одному на строку">${escape(company.phones.join('\n'))}</textarea></label>
          <label>Соцсети и мессенджеры<textarea name="social" rows="2" maxlength="4000" placeholder="Ссылки или @имя в Telegram">${escape(company.social.map(({ url }) => url).join('\n'))}</textarea></label>
        </div>
        <label>Эл. почта<textarea name="emails" rows="1" maxlength="4000" placeholder="По одному адресу на строку">${escape(company.emails.join('\n'))}</textarea></label>
        <p class="hint">Оставь поля пустыми, если не нашёл контакты.</p>
        <p class="form-status" role="status" id="check-status" hidden></p>
        <div class="actions">
          <button class="button ${demo ? 'primary' : 'secondary'}" type="submit" value="save">Сохранить проверку</button>
          ${demo ? '' : '<button class="button primary" type="submit" value="demo">Сохранить и создать демо</button>'}
        </div>
      </form>
    </details>
    ${offer}
    <form class="section-stack" id="demo-form" ${entry.showCheck && !demo ? 'hidden' : ''}>
      <h3>Данные для демо</h3>
      <label>Название<input name="name" required maxlength="180" value="${escape(fields.name)}"></label>
      <div class="field-pair"><label>Город<input name="city" maxlength="100" value="${escape(fields.city)}"></label><label>Телефон<input name="phone" type="tel" maxlength="50" value="${escape(fields.phone)}"></label></div>
      <label>Адрес<input name="address" maxlength="320" value="${escape(fields.address)}"></label>
      <label>Описание<textarea name="description" rows="2" maxlength="1200">${escape(fields.description)}</textarea></label>
      <label>Услуги · по одной на строку<textarea name="services" rows="3" maxlength="10000">${escape(fields.services.join('\n'))}</textarea></label>
      ${mayPublish ? '<label class="check-label"><input type="checkbox" name="permission"> Эти данные можно использовать в демо для компании.</label>' : ''}
      <p class="form-status" role="status" hidden></p>
      <div class="actions">
        ${demo?.public ? '<button class="button secondary" type="button" id="revoke-demo">Отключить старую ссылку</button>' : ''}
        <button class="button ${mayPublish ? 'secondary' : 'primary'}" type="submit" value="draft">${demo ? (demo.public ? 'Сохранить без публикации' : 'Обновить демо') : 'Создать демо'}</button>
        ${mayPublish ? `<button class="button primary" type="submit" value="public">${demo?.public ? 'Обновить ссылку' : 'Опубликовать демо'}</button>` : ''}
      </div>
    </form>`;
}

grid.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-company]');
  if (!button) return;
  const id = button.dataset.company;
  const operation = ++companyRequest;
  $('#company-dialog-title').textContent = button.closest('.company').querySelector('h3').textContent;
  $('#company-content').textContent = 'Загружаем карточку…';
  currentCompany = null;
  companyDialog.showModal();
  try {
    const entry = await api('/companies/' + id);
    if (operation !== companyRequest || !companyDialog.open) return;
    currentCompany = entry;
    entry.showCheck = button.dataset.mode === 'check';
    if (!entry.demo && button.dataset.mode === 'demo') {
      const result = await api('/companies/' + id + '/demo', request('PUT', demoData(entry.company)));
      entry.demo = result.demo;
      reload();
    }
    renderCompany(entry);
  } catch (error) {
    if (operation === companyRequest && companyDialog.open) $('#company-content').textContent = error.message;
  }
});

companyDialog.addEventListener('change', async (event) => {
  if (event.target.name === 'websiteStatus' && event.target.form?.id === 'company-check') {
    const form = event.target.form;
    const present = event.target.value === 'present';
    $('[data-websites]', form).hidden = !present;
    form.elements.websites.required = present;
    form.elements.websites.disabled = !present;
    return;
  }
  if (event.target.id !== 'site-verdict' || !currentCompany) return;
  const entry = currentCompany;
  const result = $('#company-status');
  try {
    const data = await api('/companies/' + entry.company.id, request('PATCH', { verdict: event.target.value }));
    entry.company = data.company;
    status(result, 'Оценка сайта сохранена.');
    if (entry.demo) $('#offer-text').value = proposal(entry.company, entry.demo, demoLink(entry.demo));
    reload();
  } catch (error) {
    status(result, error.message, true);
  }
});

companyDialog.addEventListener('submit', async (event) => {
  if (event.target.id === 'company-check' && currentCompany) {
    event.preventDefault();
    const form = event.target;
    if (form.dataset.saving) return;
    form.dataset.saving = 'true';
    const entry = currentCompany;
    const button = event.submitter;
    const createDemo = button.value === 'demo';
    const data = Object.fromEntries(new FormData(form));
    const result = $('#check-status', form);
    buttonBusy(button, true, 'Сохраняем…');
    status(result, '');
    try {
      const saved = await api('/companies/' + entry.company.id + '/check', request('PUT', { ...data, createDemo }));
      Object.assign(entry, saved, { showCheck: !createDemo });
      renderCompany(entry);
      if (currentCompany === entry && companyDialog.open) {
        if (createDemo) {
          $('#offer-text').focus();
          status($('#offer-status'), 'Проверка сохранена. Предпросмотр готов.');
        } else {
          $('#company-check button[type=submit]').focus();
          status($('#check-status'), 'Проверка сохранена.');
        }
      }
      reload();
    } catch (error) {
      status(result, error.message, true);
    } finally {
      delete form.dataset.saving;
      buttonBusy(button, false);
    }
    return;
  }
  if (event.target.id !== 'demo-form' || !currentCompany) return;
  event.preventDefault();
  const entry = currentCompany;
  const data = Object.fromEntries(new FormData(event.target));
  const result = $('.form-status', event.target);
  const submitter = event.submitter;
  buttonBusy(submitter, true, 'Готовим демо…');
  try {
    const response = await api('/companies/' + entry.company.id + '/demo', request('PUT', {
      ...data, category: entry.company.category, publish: submitter.value === 'public', permission: data.permission === 'on',
    }));
    entry.demo = response.demo;
    renderCompany(entry);
    if (currentCompany === entry) {
      companyDialog.scrollTop = 0;
      status($('#offer-status'), entry.demo.public ? 'Демо опубликовано.' : 'Предпросмотр готов.');
    }
    reload();
  } catch (error) {
    status(result, error.message, true);
  } finally {
    buttonBusy(submitter, false);
  }
});

companyDialog.addEventListener('click', async (event) => {
  const button = event.target.closest('button');
  const entry = currentCompany;
  if (!entry) return;
  if (button?.id === 'copy-offer') {
    try {
      await copyText($('#offer-text'));
      status($('#offer-status'), 'Сообщение скопировано.');
    } catch (error) {
      status($('#offer-status'), error.message, true);
    }
  }
  if (button?.id === 'revoke-demo') {
    try {
      const response = await api('/companies/' + entry.company.id + '/demo', { method: 'DELETE' });
      entry.demo = response.demo;
      renderCompany(entry);
      status($('#offer-status'), 'Старая ссылка отключена.');
      reload();
    } catch (error) {
      status($('#offer-status'), error.message, true);
    }
  }
});

async function init() {
  try {
    state.settings = await api('/settings');
    setConnection();
  } catch (error) {
    status($('#search-status'), error.message, true);
  }
  reload();
}
init();
