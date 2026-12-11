import { parse } from 'csv-parse/sync';
import readXlsx from 'read-excel-file/node';
import { companyData, list, normalized } from './companies.js';

const headings = {
  name: ['название', 'название организации', 'название компании', 'наименование', 'наименование организации', 'название фирмы', 'организация', 'фирма', 'name'],
  address: ['адрес', 'полный адрес', 'адрес филиала', 'адрес организации', 'address'],
  city: ['город', 'населенный пункт', 'city'],
  category: ['категория', 'рубрика', 'рубрики', 'вид деятельности', 'category'],
  phone: ['телефон', 'телефоны', 'номер телефона', 'контактные телефоны', 'phone', 'phones'],
  email: ['email', 'e mail', 'электронная почта', 'почта'],
  site: ['сайт', 'сайты', 'веб сайт', 'web сайт', 'website', 'websites', 'url сайта'],
  social: ['соцсети', 'социальные сети', 'мессенджеры', 'соцсети и мессенджеры', 'social'],
  rating: ['рейтинг', 'оценка', 'рейтинг 2гис', 'rating'],
  reviews: ['отзывы', 'число отзывов', 'количество отзывов', 'reviews', 'review count'],
  services: ['услуги', 'список услуг', 'services'],
  description: ['описание', 'о компании', 'description'],
  source: ['карточка 2гис', 'ссылка на карточку', 'ссылка 2гис', 'ссылка на 2гис', '2гис', '2gis', 'source url'],
  id: ['id', 'id 2гис', 'ид 2гис', 'идентификатор', 'id филиала', 'external id', 'branch id'],
};

const headerKeys = new Map(Object.entries(headings).flatMap(([key, labels]) => labels.map((label) => [normalized(label), key])));
const namedSocial = new Map([['telegram', 'Telegram'], ['телеграм', 'Telegram'], ['whatsapp', 'WhatsApp'], ['ватсап', 'WhatsApp'], ['вконтакте', 'ВКонтакте'], ['vk', 'ВКонтакте'], ['макс', 'MAX'], ['max', 'MAX']]);

function csvRows(buffer) {
  let content;
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    content = new TextDecoder('windows-1251').decode(buffer);
  }
  if (/^sep=[,;\t]\r?\n/i.test(content)) content = content.replace(/^sep=[,;\t]\r?\n/i, '');
  const firstLine = content.split(/\r?\n/).find((line) => line.trim()) || '';
  const best = [',', ';', '\t'].map((delimiter) => {
    let columns = [];
    try {
      columns = parse(firstLine, { delimiter, relax_quotes: true })[0] || [];
    } catch {
      // This separator cannot parse the header.
    }
    const matches = columns.filter((column) => headerKeys.has(normalized(column))).length;
    return { delimiter, matches, length: columns.length };
  }).sort((a, b) => b.matches - a.matches || b.length - a.length)[0];
  return parse(content, { delimiter: best.delimiter, bom: true, skip_empty_lines: true, relax_column_count: true, max_record_size: 100000 });
}

function parseRows(rows, defaults) {
  const index = rows.findIndex((row, i) => i < 15 && row.some((value) => headerKeys.get(normalized(value)) === 'name'));
  if (index < 0) return null;
  const header = rows[index].map(normalized);
  const keys = header.map((name) => headerKeys.get(name) || name);
  const cell = (row, key) => keys.flatMap((name, i) => name === key && row[i] != null ? [row[i]] : []);
  const first = (row, key) => cell(row, key)[0] ?? '';
  const parts = (row, key) => cell(row, key).flatMap((value) => list(value));
  const links = (row, key) => cell(row, key).flatMap((value) => list(String(value).replace(/,\s*(?=https?:\/\/)/g, ';')));
  const companies = [];
  let skipped = 0;
  for (const row of rows.slice(index + 1)) {
    if (!row.some((cell) => cell !== null && cell !== '')) continue;
    const sourceUrl = first(row, 'source');
    const social = links(row, 'social').map((url) => ({ url, label: 'Соцсеть' }));
    for (const [heading, label] of namedSocial) {
      for (const value of links(row, heading)) {
        social.push({ url: label === 'Telegram' && /^@[a-z\d_]+$/i.test(value) ? 'https://t.me/' + value.slice(1) : value, label });
      }
    }
    const websites = links(row, 'site');
    const company = companyData({
      name: first(row, 'name'), address: first(row, 'address'),
      city: first(row, 'city') || defaults.city, category: first(row, 'category') || defaults.category,
      phones: cell(row, 'phone').flatMap((value) => String(value).split(/[;\n,]+/)), emails: parts(row, 'email'),
      websites, social, rating: first(row, 'rating'),
      reviews: first(row, 'reviews'), services: parts(row, 'services'), description: first(row, 'description'),
      sourceUrl, externalId: first(row, 'id') || String(sourceUrl).match(/\/firm\/(\d+)/)?.[1],
      siteKnown: keys.includes('site') && !websites.some((value) => /^(есть|да|неизвестно)$/i.test(value)),
      source: 'import',
    });
    if (company.name) companies.push(company);
    else skipped++;
  }
  return { companies, skipped };
}

export async function readImport(buffer, filename, defaults) {
  if (/\.xlsx$/i.test(filename)) {
    for (const sheet of (await readXlsx(buffer)).slice(0, 20)) {
      const result = parseRows(sheet.data, defaults);
      if (result?.companies.length) return result;
    }
  } else if (/\.csv$/i.test(filename)) {
    const result = parseRows(csvRows(buffer), defaults);
    if (result?.companies.length) return result;
  } else {
    throw new Error('Поддерживаются только файлы CSV и XLSX.');
  }
  throw new Error('Не найдены строки компаний. Проверь колонку «Название» на листе выгрузки.');
}
