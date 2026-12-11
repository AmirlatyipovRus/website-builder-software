import { companyData } from './companies.js';

const samples = [
  ['Моторный ряд', 'Советский район', 4.9, 186, 'phone telegram', ['Компьютерная диагностика', 'Замена масла', 'Ремонт подвески']],
  ['Точный ход', 'Вахитовский район', 4.8, 142, 'phone telegram', ['Диагностика ходовой', 'Развал-схождение']],
  ['Гараж на Юге', 'Приволжский район', 4.9, 107, 'phone whatsapp', ['Ремонт тормозов', 'Ежегодное ТО']],
  ['Детали хода', 'Ново-Савиновский район', 4.7, 95, 'phone vk', ['Шиномонтаж', 'Балансировка колёс']],
  ['Ровный старт', 'Советский район', 4.8, 76, 'phone telegram', ['Компьютерная диагностика']],
  ['Городской бокс', 'Кировский район', 4.6, 62, 'phone', ['Замена масла']],
  ['Механика рядом', 'Авиастроительный район', 4.7, 38, 'phone vk', []],
  ['Привод и тормоза', 'Московский район', 4.5, 23, 'phone', []],
  ['Верный пробег', 'Кировский район', 4.8, 91, 'phone website', ['Замена расходников']],
  ['Техосмотр 16', 'Московский район', 4.6, 74, 'phone website', []],
  ['На подъёмнике', 'Советский район', 4.1, 8, '', []],
  ['Автоуход', 'Авиастроительный район', null, null, '', []],
];

export function seedSamples(store) {
  if (store.settings().samplesSeeded === 'yes') return;
  const companies = samples.map(([name, address, rating, reviews, features, services], index) => companyData({
    name, address, city: 'Казань', category: 'Автосервисы', rating, reviews, services, source: 'sample',
    phones: features.includes('phone') ? ['+7 (000) 000-00-' + String(index + 1).padStart(2, '0')] : [],
    websites: features.includes('website') ? ['https://autoservice.example'] : [],
    social: features.includes('telegram') ? [{ url: 'https://t.me/', label: 'Telegram' }]
      : features.includes('whatsapp') ? [{ url: 'https://wa.me/', label: 'WhatsApp' }]
        : features.includes('vk') ? [{ url: 'https://vk.com/', label: 'ВКонтакте' }] : [],
  }));
  store.upsert(companies);
  const redrawExample = store.all().find((company) => company.source === 'sample' && company.name === 'Верный пробег');
  if (redrawExample) store.setVerdict(redrawExample.id, 'redesign');
  store.saveSettings({ samplesSeeded: 'yes' });
}
