import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../server.js';
import { companyData } from '../lib/companies.js';
import { openStore } from '../lib/db.js';

async function serverFor(t, options = {}) {
  const store = openStore(':memory:');
  const app = createApp({ store, examples: false, password: '', publicBase: '', ...options });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(() => { store.close(); resolve(); })));
  const base = 'http://127.0.0.1:' + server.address().port;
  const auth = options.password ? { Authorization: 'Basic ' + Buffer.from('admin:' + options.password).toString('base64') } : {};

  return {
    store,
    async call(path, { method, body, raw = false, remote = false, headers = {} } = {}) {
      return fetch(base + path, {
        method, redirect: 'manual',
        headers: { ...(remote ? {} : auth), ...headers },
        body: raw ? body : body === undefined ? undefined : JSON.stringify(body),
      });
    },
    json(path, method, body) {
      return fetch(base + path, {
        method, headers: { ...auth, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    },
  };
}

test('повторный импорт, выбор Tier и отдельные оценки', async (t) => {
  const server = await serverFor(t);
  const csv = [
    'Название;Адрес;Сайт;Телефон;Telegram;Рейтинг;Количество отзывов;Услуги',
    'Мотор;Центр;;+7 000 000-00-01;https://t.me/autodemo;4,8;120;"Диагностика;Замена масла"',
    'Бокс;Север;service.example;+7 000 000-00-02;;5;3;',
    'Бокс;Юг;service.example;;;;;',
    'Карточка;;;;;;;',
  ].join('\n');
  async function importCsv() {
    const response = await server.call('/api/import?filename=companies.csv&city=Казань&category=Автосервисы', {
      method: 'POST', raw: true, headers: { 'Content-Type': 'application/octet-stream' }, body: csv,
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  assert.deepEqual(await importCsv(), { added: 4, updated: 0, skipped: 0 });
  assert.deepEqual(await importCsv(), { added: 0, updated: 4, skipped: 0 });
  const result = await (await server.json('/api/companies')).json();
  assert.equal(result.counts['no-site'], 1);
  assert.equal(result.counts.tier2, 2);
  assert.equal(result.counts.tier3, 1);
  const [lead, withSite] = result.items;
  assert.equal(lead.name, 'Мотор');
  assert.equal(lead.rating, 4.8);
  assert.equal(lead.reviews, 120);
  assert.deepEqual(lead.services, ['Диагностика', 'Замена масла']);
  assert.ok(lead.priority > withSite.priority);
  const saved = await server.json('/api/companies/' + withSite.id, 'PATCH', { verdict: 'redesign' });
  assert.equal((await saved.json()).company.tier, 'tier1');
});

test('поиск ограничен городом и рубрикой, а отсутствие доступа к контактам видно', async (t) => {
  const calls = [];
  const request = async (url) => {
    calls.push(url);
    const qs = url.searchParams;
    if (url.pathname === '/2.0/region/search') return Response.json({ result: { items: [{ id: '39', name: 'Казань' }] } });
    if (url.pathname === '/2.0/catalog/rubric/search') {
      return Response.json({ result: { items: [{ id: '401', name: 'Автосервис', type: 'rubric' }] } });
    }
    if (qs.get('type') === 'adm_div.city') return Response.json({ result: { items: [{ id: '12345', name: 'Казань' }] } });
    if (qs.get('fields').includes('items.contact_groups')) return Response.json({ meta: { code: 403 } }, { status: 403 });
    return Response.json({ result: { items: [{ id: '123456789', name: 'Тестовый бокс', reviews: { rating: 4.7, review_count: 70 } }], total: 1 } });
  };
  const server = await serverFor(t, { request });
  await server.json('/api/settings', 'PUT', { dgisKey: 'key-for-test' });
  const found = await (await server.json('/api/search', 'POST', { city: 'Казань', category: 'Автосервис', page: 1 })).json();
  assert.equal(found.found, 1);
  assert.equal(found.scope, 'rubric');
  assert.equal(found.contactsAvailable, false);
  assert.equal(calls.at(-1).hostname, 'catalog.api.2gis.com');
  assert.equal(calls.at(-1).searchParams.get('city_id'), '12345');
  assert.equal(calls.at(-1).searchParams.get('rubric_id'), '401');
  const catalog = await (await server.json('/api/companies')).json();
  assert.equal(catalog.items[0].tier, 'unknown');
  assert.equal(catalog.items[0].priority, null);
  const settings = await (await server.json('/api/settings')).json();
  assert.equal(settings.keyConfigured, true);
  assert.doesNotMatch(JSON.stringify(settings), /key-for-test/);
});

test('публикация и отзыв ссылки, внешний шаблон и граница доступа к кабинету', async (t) => {
  const server = await serverFor(t, { publicBase: 'https://catalog.example', password: 'testing-password' });
  assert.equal((await server.call('/api/companies', { remote: true })).status, 401);
  await server.json('/api/settings', 'PUT', {
    portfolioUrl: 'https://portfolio.example', templateUrl: 'https://template.example/path',
  });
  const imported = await server.call('/api/import?filename=companies.csv', {
    method: 'POST', raw: true, headers: { 'Content-Type': 'application/octet-stream' }, body: 'Название,Сайт\nМотор,',
  });
  assert.equal(imported.status, 200);
  const card = (await (await server.json('/api/companies')).json()).items[0];
  const path = '/api/companies/' + card.id + '/demo';
  const record = { name: 'Мотор', services: ['Мойка'], description: 'Пробный сайт' };
  const { demo: draft } = await (await server.json(path, 'PUT', record)).json();
  assert.equal((await server.call('/demo/' + draft.token + '/data', { remote: true })).status, 401);
  const denied = await server.json(path, 'PUT', { ...record, publish: true });
  assert.equal(denied.status, 422);
  const published = await (await server.json(path, 'PUT', { ...record, publish: true, permission: true })).json();
  assert.equal(published.demo.token, draft.token);
  const link = await server.call('/demo/' + draft.token, { remote: true });
  assert.equal(link.status, 302);
  assert.equal(link.headers.get('location'), 'https://template.example/path?demo=' + draft.token);
  const feed = await server.call('/demo/' + draft.token + '/data', { remote: true, headers: { Origin: 'https://template.example' } });
  assert.equal(feed.headers.get('access-control-allow-origin'), 'https://template.example');
  assert.deepEqual((await feed.json()).services, ['Мойка']);
  await server.json(path, 'DELETE');
  assert.equal((await server.call('/demo/' + draft.token, { remote: true })).status, 404);
});

test('очередь проверки, ручные контакты и черновик переживают повторный поиск', async (t) => {
  const server = await serverFor(t);
  const sourceCard = {
    name: 'Мотор', externalId: '123456789', source: 'api', city: 'Казань',
    category: 'Автосервис', rating: 4.8, reviews: 140, siteKnown: false,
  };
  server.store.upsert([
    companyData({ ...sourceCard, externalId: '123456788', name: 'Мастер', rating: 5, reviews: 3 }),
    companyData(sourceCard),
  ]);
  const queuePath = '/api/companies?tier=unknown&sort=reputation';
  const initial = await (await server.json(queuePath)).json();
  assert.deepEqual(initial.items.map(({ name }) => name), ['Мотор', 'Мастер']);
  const path = '/api/companies/' + initial.items[0].id;
  assert.equal((await server.json(path + '/check', 'PUT', {
    websiteStatus: 'present', websites: 'https://t.me/verify_test',
  })).status, 422);

  const check = {
    websiteStatus: 'absent', phones: '+7 (999) 000-00-01',
    social: '@verify_test\nhttps://vk.com/verify_test', emails: 'shop@example.test', createDemo: true,
  };
  const saved = await (await server.json(path + '/check', 'PUT', check)).json();
  assert.equal(saved.company.tier, 'no-site');
  assert.equal(saved.company.hasDemo, true);
  assert.equal(saved.company.social[0].url, 'https://t.me/verify_test');
  assert.equal(saved.demo.phone, check.phones);
  assert.equal(saved.demo.public, false);
  assert.deepEqual((await (await server.json(queuePath)).json()).items.map(({ name }) => name), ['Мастер']);

  server.store.upsert([companyData({ ...sourceCard, rating: 4.9, siteKnown: true, websites: ['https://unverified.example'] })]);
  const afterSearch = await (await server.json(path)).json();
  assert.equal(afterSearch.company.rating, 4.9);
  assert.equal(afterSearch.company.tier, 'no-site');
  assert.equal(afterSearch.company.phones[0], check.phones);
  assert.deepEqual(afterSearch.company.websites, []);

  const updated = await (await server.json(path + '/check', 'PUT', {
    websiteStatus: 'present', websites: 'service.example', createDemo: true,
  })).json();
  assert.equal(updated.company.tier, 'tier2');
  assert.deepEqual(updated.company.websites, ['https://service.example/']);
  assert.deepEqual(updated.demo, saved.demo);

  const noContacts = await (await server.json(path + '/check', 'PUT', { websiteStatus: 'absent' })).json();
  assert.equal(noContacts.company.tier, 'tier3');
});
