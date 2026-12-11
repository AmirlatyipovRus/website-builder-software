import { clean, companyData, linkType, normalized, webUrl } from './companies.js';

const endpoint = 'https://catalog.api.2gis.com';
const contactsField = 'items.contact_groups';
const branchFields = ['items.reviews', 'items.rubrics', 'items.name_ex', 'items.city_alias'];
const pageSize = 10;

export class DgisError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

export function mapBranch(item, city, category, contactsAvailable) {
  const phones = [];
  const emails = [];
  const websites = [];
  const social = [];
  for (const group of item.contact_groups ?? []) {
    for (const contact of group.contacts ?? []) {
      const type = clean(contact.type).toLowerCase();
      const value = clean(contact.value || contact.text, 500);
      if (['phone', 'mobile'].includes(type)) {
        phones.push(value.replace(/^tel:/, ''));
      } else if (['email', 'e-mail'].includes(type)) {
        emails.push(value.replace(/^mailto:/, ''));
      } else {
        const attached = webUrl(contact.url);
        const url = attached && linkType(attached) !== '2ГИС' ? attached : webUrl(value);
        if (!url) continue;
        const label = linkType(url);
        if (label === 'Сайт' && ['website', 'web', 'site', 'url'].includes(type)) websites.push(url);
        else if (label !== '2ГИС') social.push({ url, label: label === 'Сайт' ? 'Соцсеть' : label });
      }
    }
  }

  return companyData({
    externalId: item.id,
    name: item.name_ex?.primary || item.name,
    address: [item.address_name, item.address_comment].filter(Boolean).join(', '),
    city,
    category,
    phones, emails, websites, social,
    rating: item.reviews?.rating ?? item.reviews?.general_rating,
    reviews: item.reviews?.review_count ?? item.reviews?.general_review_count,
    services: (item.service_list ?? []).map((value) => typeof value === 'string' ? value : value?.name),
    siteKnown: contactsAvailable && Array.isArray(item.contact_groups),
    source: 'api',
  });
}

export function createDgis({ key, regionsKey = key, categoriesKey = key, request = fetch } = {}) {
  const scopes = new Map();

  async function get(path, params, apiKey) {
    const url = new URL(path, endpoint);
    url.search = new URLSearchParams({ ...params, locale: 'ru_RU', key: apiKey }).toString();
    let response;
    try {
      response = await request(url, { signal: AbortSignal.timeout(12000), redirect: 'error' });
    } catch (error) {
      const timedOut = error.name === 'TimeoutError';
      throw new DgisError(timedOut ? '2ГИС не ответил вовремя. Повтори поиск.' : 'Нет связи с API 2ГИС. Повтори поиск.');
    }
    const body = await response.json().catch(() => null);
    const code = Number(body?.meta?.code || response.status);
    if (response.ok && code === 200 && body?.result) return body.result;
    if (code === 404) return { items: [], total: 0 };
    if (code === 400 && /Length of parameter 'page' should be from 1 to \d+/i.test(body?.meta?.error?.message || '')) {
      throw new DgisError('Достигнут предел страниц для этого ключа 2ГИС.', 416);
    }
    if (code === 401 || code === 403) throw new DgisError('Ключ 2ГИС не даёт доступ к этому разделу API. Проверь разрешения ключа.', code);
    if (code === 429) throw new DgisError('Достигнут лимит запросов 2ГИС. Повтори поиск позже.', 429);
    throw new DgisError('2ГИС вернул ошибку поиска. Проверь город, категорию и разрешения ключа.', code === 400 ? 400 : 502);
  }

  async function findScope(city, category) {
    const cacheKey = [normalized(city), normalized(category)].join('|');
    const cached = scopes.get(cacheKey);
    if (cached?.expires > Date.now()) return cached.data;
    const regions = await get('/2.0/region/search', { q: city }, regionsKey);
    const region = regions.items?.find((item) => normalized(item.name) === normalized(city)) ?? regions.items?.[0];
    if (!region) throw new DgisError('2ГИС не нашёл город. Проверь написание.', 422);
    const data = { region_id: region.id };
    const cities = await get('/3.0/items', { ...data, q: city, type: 'adm_div.city' }, key);
    const exactCity = cities.items?.find((item) => normalized(item.name) === normalized(city));
    if (exactCity) data.city_id = exactCity.id;
    else if (normalized(region.name) !== normalized(city)) throw new DgisError('Не удалось однозначно определить город. Уточни его название.', 422);

    try {
      const rubrics = await get('/2.0/catalog/rubric/search', { region_id: data.region_id, q: category }, categoriesKey);
      const names = [normalized(category)];
      if (names[0] === 'автосервисы' || names[0] === 'автосервис') names.push('авторемонт');
      const exactRubric = rubrics.items?.find((item) => item.type === 'rubric' &&
        [item.name, item.title, item.keyword].some((value) => names.includes(normalized(value))));
      if (exactRubric) data.rubric_id = exactRubric.id;
    } catch (error) {
      if (![400, 401, 403].includes(error.status)) throw error;
    }
    if (!data.rubric_id) data.q = category;
    if (scopes.size >= 100) scopes.delete(scopes.keys().next().value);
    scopes.set(cacheKey, { data, expires: Date.now() + 15 * 60 * 1000 });
    return data;
  }

  async function search(city, category, page) {
    if (!key) throw new DgisError('Для поиска добавь ключ API 2ГИС в настройки или импортируй выгрузку.', 409);
    const scope = await findScope(city, category);
    const params = { ...scope, type: 'branch', page, page_size: pageSize };
    let contactsAvailable = true;
    let result;
    try {
      result = await get('/3.0/items', { ...params, fields: [...branchFields, contactsField].join(',') }, key);
    } catch (error) {
      if (error.status === 416) {
        return { companies: [], contactsAvailable: true, total: null, scope: scope.rubric_id ? 'rubric' : 'query', more: false, limited: true };
      }
      if (![400, 403].includes(error.status)) throw error;
      contactsAvailable = false;
      try {
        result = await get('/3.0/items', { ...params, fields: branchFields.join(',') }, key);
      } catch (fallbackError) {
        if (fallbackError.status !== 416) throw fallbackError;
        return { companies: [], contactsAvailable: false, total: null, scope: scope.rubric_id ? 'rubric' : 'query', more: false, limited: true };
      }
    }
    const items = result.items ?? [];
    if (items.length && items.every((item) => !Array.isArray(item.contact_groups))) contactsAvailable = false;
    return {
      companies: items.map((item) => mapBranch(item, city, category, contactsAvailable)).filter((item) => item.name),
      contactsAvailable,
      total: result.total ?? null,
      scope: scope.rubric_id ? 'rubric' : 'query',
      more: items.length === pageSize && (result.total == null || page * pageSize < result.total),
    };
  }
  return { search };
}
