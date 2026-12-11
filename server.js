import express from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { openStore } from './lib/db.js';
import { createDgis, DgisError } from './lib/dgis.js';
import { clean, companyCheck, list, normalized, reviewScore, webUrl } from './lib/companies.js';
import { readImport } from './lib/import.js';
import { seedSamples } from './lib/samples.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const publicDir = join(root, 'public');
const tokenPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const guarded = ['127.0.0.1', '::1', 'localhost'];
const verdicts = new Set(['pending', 'redesign', 'ok']);
const tiers = new Set(['all', 'no-site', 'tier1', 'tier2', 'tier3', 'unknown']);
const digest = (text) => createHash('sha256').update(text).digest();

function httpsBase(value) {
  if (!value) return '';
  const url = new URL(value);
  const path = url.pathname.replace(/\/$/, '');
  const validPath = !path || /^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+$/.test(path);
  if (url.protocol !== 'https:' || !validPath || url.search || url.hash || url.username || url.password) {
    throw new Error('PUBLIC_BASE_URL должен быть HTTPS-адресом приложения с необязательным префиксом пути.');
  }
  return url.origin + path;
}

export function createApp({
  store = openStore(), password = process.env.ADMIN_PASSWORD || '',
  publicBase = httpsBase(process.env.PUBLIC_BASE_URL), request = fetch,
  examples = process.env.SEED_EXAMPLES !== '0', port = process.env.PORT || 3040,
} = {}) {
  const app = express();
  const localBase = 'http://127.0.0.1:' + port;
  const publicOrigin = publicBase ? new URL(publicBase).origin : '';
  let currentProvider, currentKey;
  if (examples) seedSamples(store);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' });
    next();
  });

  function admin(req, res, next) {
    if (!password) return next();
    const [type, value] = (req.get('authorization') || '').split(' ', 2);
    const credentials = type?.toLowerCase() === 'basic' && value ? Buffer.from(value, 'base64').toString('utf8') : '';
    if (timingSafeEqual(digest(credentials), digest('admin:' + password))) return next();
    res.set('WWW-Authenticate', 'Basic realm="2GIS workspace", charset="UTF-8"').status(401).send('Введите логин admin и пароль кабинета.');
  }

  function settings() {
    const saved = store.settings();
    return {
      portfolioUrl: saved.portfolioUrl ?? webUrl(process.env.PORTFOLIO_URL), templateUrl: saved.templateUrl || '',
      keyConfigured: Boolean(process.env.DGIS_API_KEY || saved.dgisKey),
      publicBase, localBase,
    };
  }

  function provider() {
    const saved = store.settings();
    const key = process.env.DGIS_API_KEY || saved.dgisKey || '';
    if (!currentProvider || currentKey !== key) {
      currentKey = key;
      currentProvider = createDgis({
        key, regionsKey: process.env.DGIS_REGIONS_KEY || key,
        categoriesKey: process.env.DGIS_CATEGORIES_KEY || key, request,
      });
    }
    return currentProvider;
  }

  function demoForToken(token) {
    return tokenPattern.test(token) ? store.byToken(token) : null;
  }

  function setPreviewHeaders(res) {
    res.set('Cache-Control', 'no-store');
    res.set('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  }

  app.use('/fonts', express.static(join(root, 'node_modules/@fontsource-variable/manrope/files'), { maxAge: '1d', index: false }));
  app.use('/icons', express.static(join(root, 'node_modules/lucide-static/icons'), { maxAge: '1d', index: false }));
  for (const asset of ['styles.css', 'preview.js', 'connect.js', 'favicon.svg']) {
    app.get('/' + asset, (_req, res) => res.sendFile(join(publicDir, asset)));
  }

  app.get('/demo/:token', (req, res) => {
    setPreviewHeaders(res);
    const demo = demoForToken(req.params.token);
    if (!demo) return res.status(404).sendFile(join(publicDir, 'missing.html'));
    const template = settings().templateUrl;
    if (demo.public && publicBase) {
      if (template) {
        const url = new URL(template);
        url.searchParams.set('demo', demo.token);
        return res.redirect(url.href);
      }
      return res.sendFile(join(publicDir, 'preview.html'));
    }
    admin(req, res, () => res.sendFile(join(publicDir, 'preview.html')));
  });

  app.get('/demo/:token/data', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const demo = demoForToken(req.params.token);
    if (!demo) return res.status(404).json({ error: 'Демо недоступно.' });
    if (demo.public && publicBase) {
      const template = settings().templateUrl;
      const origin = req.get('origin');
      if (template && origin && origin === new URL(template).origin) {
        res.set('Access-Control-Allow-Origin', origin);
        res.vary('Origin');
      }
      return res.json(demo);
    }
    admin(req, res, () => res.json(demo));
  });

  app.use('/api', admin, (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!['GET', 'HEAD'].includes(req.method) && req.get('Sec-Fetch-Site') === 'cross-site') {
      return res.status(403).json({ error: 'Открой кабинет перед сохранением данных.' });
    }
    if (!['GET', 'HEAD'].includes(req.method) && req.get('origin')) {
      const trusted = new Set([publicOrigin, localBase, 'http://localhost:' + port]);
      if (!trusted.has(req.get('origin'))) return res.status(403).json({ error: 'Используй адрес кабинета из настроек сервера.' });
    }
    next();
  }, express.json({ limit: '100kb' }));

  app.get('/api/settings', (_req, res) => res.json(settings()));
  app.put('/api/settings', (req, res) => {
    const input = req.body ?? {};
    const values = {};
    for (const [field, label] of [['portfolioUrl', 'портфолио'], ['templateUrl', 'шаблона']]) {
      const value = clean(input[field], 2048);
      const url = webUrl(value);
      if (value && !url) return res.status(422).json({ error: 'Укажи рабочий адрес ' + label + ' с доменом.' });
      if (field === 'templateUrl' && url && !url.startsWith('https://')) {
        return res.status(422).json({ error: 'Ссылка на шаблон должна использовать HTTPS.' });
      }
      values[field] = url;
    }
    if (clean(input.dgisKey, 512)) values.dgisKey = clean(input.dgisKey, 512);
    if (input.clearKey === true) values.dgisKey = '';
    store.saveSettings(values);
    res.json(settings());
  });

  app.get('/api/companies', (req, res) => {
    const { dataset, tier, sort } = req.query;
    const search = normalized(req.query.q);
    const city = normalized(req.query.city);
    const category = normalized(req.query.category);
    const page = Math.max(1, Math.min(100000, Math.floor(Number(req.query.page) || 1)));
    const all = store.all();
    const sampleCount = all.filter((company) => company.source === 'sample').length;
    const realCount = all.length - sampleCount;
    const selected = dataset === 'sample' || (dataset !== 'real' && !realCount && sampleCount) ? 'sample' : 'real';
    const filtered = all.filter((c) => (c.source === 'sample') === (selected === 'sample') &&
      (!search || normalized([c.name, c.address, c.city, ...c.phones].join(' ')).includes(search)) &&
      (!city || normalized(c.city) === city) && (!category || normalized(c.category) === category));
    const counts = Object.fromEntries([...tiers].map((key) => [key, 0]));
    for (const company of filtered) counts[company.tier]++;
    counts.all = filtered.length;
    const result = filtered.filter((entry) => !tiers.has(tier) || tier === 'all' || entry.tier === tier);
    result.sort((a, b) => {
      if (sort === 'reputation') return reviewScore(b) - reviewScore(a) || (b.reviews ?? -1) - (a.reviews ?? -1) || a.id - b.id;
      if (sort === 'rating') return (b.rating ?? -1) - (a.rating ?? -1) || (b.reviews ?? -1) - (a.reviews ?? -1) || a.id - b.id;
      if (sort === 'reviews') return (b.reviews ?? -1) - (a.reviews ?? -1) || (b.rating ?? -1) - (a.rating ?? -1) || a.id - b.id;
      return (b.priority ?? -1) - (a.priority ?? -1) || (b.reviews ?? -1) - (a.reviews ?? -1) || a.id - b.id;
    });
    const length = 16;
    res.json({ items: result.slice((page - 1) * length, page * length), counts, selected, sampleCount, realCount, more: result.length > page * length });
  });

  app.post('/api/search', async (req, res) => {
    const { city, category, page } = req.body ?? {};
    const cityName = clean(city, 100);
    const categoryName = clean(category, 100);
    const pageNumber = Number(page);
    if (!cityName || !categoryName || !Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > 1000000) {
      return res.status(422).json({ error: 'Укажи город и категорию.' });
    }
    const { companies, ...status } = await provider().search(cityName, categoryName, pageNumber);
    res.json({ ...store.upsert(companies), ...status, found: companies.length });
  });

  app.post('/api/import', express.raw({ type: 'application/octet-stream', limit: '8mb' }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(422).json({ error: 'Выбери файл выгрузки.' });
    let imported;
    try {
      imported = await readImport(req.body, clean(req.query.filename), { city: clean(req.query.city), category: clean(req.query.category) });
    } catch (error) {
      const explanation = /^(Поддерживаются|Не найдены)/.test(error.message) ? error.message : 'Не удалось прочитать выгрузку. Проверь формат CSV или XLSX.';
      return res.status(422).json({ error: explanation });
    }
    if (imported.companies.length > 50000) return res.status(422).json({ error: 'В одном файле может быть до 50 000 компаний. Раздели выгрузку.' });
    res.json({ ...store.upsert(imported.companies), skipped: imported.skipped });
  });

  app.param('id', (req, res, next, value) => {
    req.company = /^\d+$/.test(value) ? store.company(Number(value)) : null;
    if (!req.company) return res.status(404).json({ error: 'Карточка компании не найдена.' });
    next();
  });

  app.get('/api/companies/:id', (req, res) => res.json({ company: req.company, demo: store.demo(req.company.id) }));
  app.put('/api/companies/:id/check', (req, res) => {
    const { body } = req;
    let check;
    try {
      check = companyCheck(body ?? {});
    } catch (error) {
      return res.status(422).json({ error: error.message });
    }
    res.json(store.saveCheck(req.company.id, check, body.createDemo === true));
  });
  app.patch('/api/companies/:id', (req, res) => {
    const verdict = req.body?.verdict;
    if (!verdicts.has(verdict) || !req.company.websites.length) {
      return res.status(422).json({ error: 'Выбери оценку для карточки с сайтом.' });
    }
    store.setVerdict(req.company.id, verdict);
    res.json({ company: store.company(req.company.id) });
  });

  app.put('/api/companies/:id/demo', (req, res) => {
    const input = req.body ?? {};
    const name = clean(input.name, 180);
    if (!name) return res.status(422).json({ error: 'Введи название для демо.' });
    const publish = input.publish === true;
    if (publish && (!publicBase || req.company.source === 'sample' || input.permission !== true)) {
      return res.status(422).json({ error: 'Для публикации нужен публичный адрес приложения и подтверждённые данные компании.' });
    }
    const demo = store.saveDemo(req.company.id, {
      name, address: clean(input.address, 320), city: clean(input.city, 100),
      category: clean(input.category, 100), phone: clean(input.phone, 50).replace(/[^\d+() .-]/g, ''),
      description: clean(input.description, 1200), services: list(input.services), sample: req.company.source === 'sample',
    }, publish);
    res.json({ demo });
  });

  app.delete('/api/companies/:id/demo', (req, res) => {
    store.revokeDemo(req.company.id);
    res.json({ demo: store.demo(req.company.id) });
  });

  app.get('/', admin, (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self'; style-src 'self'");
    res.sendFile(join(publicDir, 'index.html'));
  });
  app.get('/app.js', admin, (_req, res) => res.sendFile(join(publicDir, 'app.js')));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Запрос не найден.' }));
  app.use((_req, res) => res.status(404).sendFile(join(publicDir, 'missing.html')));
  app.use((error, _req, res, _next) => {
    if (error instanceof DgisError) return res.status(error.status).json({ error: error.message });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Файл превышает лимит 8 МБ.' });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Не удалось прочитать запрос.' });
    console.error(error.name, error.code || '', error.message);
    res.status(500).json({ error: 'Не удалось выполнить операцию. Повтори попытку.' });
  });
  return app;
}

const entry = process.argv[1];
if (entry && existsSync(entry) && realpathSync(entry) === fileURLToPath(import.meta.url)) {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 3040);
  const publicBase = httpsBase(process.env.PUBLIC_BASE_URL);
  if ((!guarded.includes(host) || publicBase) && !process.env.ADMIN_PASSWORD) {
    throw new Error('Задай ADMIN_PASSWORD для внешнего доступа.');
  }
  createApp({ publicBase, port }).listen(port, host, () => console.log('Каталог 2ГИС открыт на http://' + host + ':' + port));
}
