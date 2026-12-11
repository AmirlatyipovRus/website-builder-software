export const clean = (value, limit = 250) => String(value ?? '').trim().slice(0, limit);
export const list = (value) => [...new Set((Array.isArray(value) ? value : String(value ?? '').split(/[;\n]+/))
  .map((part) => clean(part, 240)).filter(Boolean))].slice(0, 40);
export const normalized = (value) => clean(value).toLocaleLowerCase('ru').replaceAll('ё', 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function webUrl(value) {
  const input = clean(value, 2048);
  if (!input || /\s/.test(input)) return '';
  try {
    const url = new URL(input.startsWith('//') ? 'https:' + input : /^[a-z][a-z\d+.-]*:/i.test(input) ? input : 'https://' + input);
    return ['https:', 'http:'].includes(url.protocol) && url.hostname.includes('.') && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

export function linkType(url) {
  const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  if (/(^|\.)(t\.me|telegram\.me|telegram\.org)$/.test(host)) return 'Telegram';
  if (/(^|\.)(wa\.me|whatsapp\.com)$/.test(host)) return 'WhatsApp';
  if (/(^|\.)(vk\.com|vk\.ru|vkontakte\.ru)$/.test(host)) return 'ВКонтакте';
  if (/(^|\.)(ok\.ru|odnoklassniki\.ru)$/.test(host)) return 'Одноклассники';
  if (/(^|\.)(instagram\.com|facebook\.com|youtube\.com|youtu\.be|viber\.com|max\.ru|tiktok\.com|taplink\.cc|taplink\.ru|linktr\.ee)$/.test(host)) return host;
  if (/(^|\.)(2gis\.[a-z.]+|go\.2gis\.com)$/.test(host)) return '2ГИС';
  return 'Сайт';
}

function number(value, maximum) {
  if (value === '' || value == null) return null;
  const parsed = Number(String(value).replace(/[\s\u00a0]/g, '').replace(',', '.'));
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= maximum ? parsed : null;
}

export function companyData(input) {
  const websites = new Set();
  const social = new Map();
  const phones = list(input.phones).filter((phone) => phone.replace(/\D/g, '').length >= 5);
  const emails = list(input.emails).filter((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
  const links = [...list(input.websites), ...(Array.isArray(input.social) ? input.social : list(input.social))];
  for (const link of links) {
    const url = webUrl(typeof link === 'object' && link ? link.url : link);
    if (!url) continue;
    const type = linkType(url);
    if (type === '2ГИС') continue;
    const label = clean(typeof link === 'object' && link ? link.label : '', 40);
    if (type === 'Сайт' && !label) websites.add(url);
    else social.set(url, { url, label: type === 'Сайт' ? label : type });
  }
  const externalId = /^\d{6,24}$/.test(clean(input.externalId)) ? clean(input.externalId) : '';
  const providerLink = webUrl(input.sourceUrl);
  return {
    externalId,
    name: clean(input.name, 180),
    address: clean(input.address, 320),
    city: clean(input.city, 100),
    category: clean(input.category, 100),
    phones, emails, websites: [...websites], social: [...social.values()],
    rating: number(input.rating, 5),
    reviews: number(input.reviews, 10000000),
    services: list(input.services),
    description: clean(input.description, 1200),
    siteKnown: input.siteKnown !== false || websites.size > 0,
    sourceUrl: externalId ? 'https://2gis.ru/firm/' + externalId :
      providerLink && linkType(providerLink) === '2ГИС' ? providerLink : '',
    source: ['sample', 'api', 'import'].includes(input.source) ? input.source : 'import',
  };
}

export function classify(company) {
  if (!company.phones.length && !company.social.length && !company.emails.length && !company.websites.length) {
    return company.siteKnown ? 'tier3' : 'unknown';
  }
  if (company.websites.length) return company.siteVerdict === 'redesign' ? 'tier1' : 'tier2';
  return company.siteKnown ? 'no-site' : 'unknown';
}

export function priority(company) {
  const tier = classify(company);
  if (tier === 'tier3' || tier === 'unknown') return null;
  const reviews = company.reviews ?? 0;
  const rating = company.rating ?? 0;
  const confidence = reviews / (reviews + 20);
  const reputation = Math.min(20, 20 * rating / 5 * (0.25 + 0.75 * confidence));
  const activity = Math.min(20, 20 * Math.log1p(reviews) / Math.log1p(150));
  const contact = Math.min(20, (company.phones.length ? 9 : 0) +
    (company.social.length ? 11 : 0) + (company.emails.length ? 6 : 0));
  const site = tier === 'no-site' ? 40 : tier === 'tier1' ? 22 : 0;
  return Math.round(site + reputation + activity + contact);
}
