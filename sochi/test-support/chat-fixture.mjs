import assert from 'node:assert/strict';
import { createGigaChatClient } from '../server/gigachat.mjs';
import { createApp } from '../server/index.mjs';
import { createTripStore } from '../server/store.mjs';
import { fixtureSearch, fixtureWeather, TEST_DATE } from './fixtures.mjs';

export const rain = 'Что можно посмотреть в Сочи, если идёт дождь?';
export const concerts = 'Какие концерты будут в Сочи в эту субботу?';
export const family = 'Составь маршрут на два дня для семьи с ребёнком';
export const revision = 'Во второй день замени прогулку на что-нибудь в помещении, бюджет тот же';
export const dates = 'Начинаем 12 декабря, бюджет 8000 рублей на всю семью';
export const weather = 'Какая погода будет там во второй день?';
export const sourceUrl = 'https://example.test/events/2026-12-12';

const config = { mode: 'gigachat', model: 'GigaChat-test', apiKey: 'fixture', tavilyApiKey: 'fixture' };
const reply = (content) => ({ content: JSON.stringify(content) });
const tool = (id, name, args) => ({ content: null, tool_calls: [
  { id, type: 'function', function: { name, arguments: JSON.stringify(args) } },
] });

export function chatFixture({ directory, calls = [], tavilyStatus = () => 200, modelStatus = () => 200 } = {}) {
  const search = async (url, request) => {
    assert.equal(url, 'https://api.tavily.com/search');
    assert.equal(request.headers.Authorization, 'Bearer fixture');
    const body = JSON.parse(request.body);
    calls.push({ provider: 'Tavily', body });
    const status = tavilyStatus();
    return Response.json({ results: status === 200 ? [
      { title: '<b>Афиша</b>', url: sourceUrl, content: 'Тестовый концерт 12 декабря 2026 года.' },
    ] : [] }, { status });
  };
  const complete = createGigaChatClient({ ...config, fetchImpl: async (url, request) => {
    assert.equal(url, 'https://foundation-models.api.cloud.ru/v1/chat/completions');
    const body = JSON.parse(request.body);
    calls.push({ provider: 'GigaChat', body });
    const status = modelStatus();
    if (status !== 200) return Response.json({}, { status });
    const { messages, tools } = body;
    assert.deepEqual(tools.map(({ function: call }) => call.name), ['search_web', 'get_weather', 'search_catalog']);
    const state = JSON.parse(messages[0].content.split('\nДанные этого чата: ').at(-1));
    const user = messages.findLast(({ role }) => role === 'user').content;
    const last = messages.at(-1);
    let message;
    if (user === rain) message = reply({ action: 'chat', reply: '**В дождь** загляните в крытый музей или океанариум.' });
    else if (user === concerts) {
      if (last.role === 'tool') {
        assert.equal(last.tool_call_id, 'concerts');
        const result = JSON.parse(last.content);
        assert.ok(!result.results.length || result.results[0].title === 'Афиша');
        message = { content: result.status === 'ok' ?
          'На **12 декабря** есть [тестовый концерт](' + result.results[0].url + ').' : 'Подтверждённых концертов пока нет.' };
      } else message = tool('concerts', 'search_web', { query: 'Афиша концерты Сочи 12 декабря 2026 организатор' });
    } else if (user === family) message = reply({ action: 'create',
      parameters: { duration: { value: 2, quote: 'два дня' }, constraints: ['для семьи с ребёнком'] }, addKinds: ['culture', 'cafe'] });
    else if (user === dates) message = reply({ action: 'edit', parameters: {
      date: { value: '2026-12-12', quote: '12 декабря' }, budget: { value: 8000, quote: '8000 рублей' },
    } });
    else if (user === revision) {
      const walk = state.active.days[1].stops.find(({ kind }) => kind === 'walk');
      message = reply({ action: 'edit', day: 2, removeStopIds: [walk.id], addKinds: ['culture'] });
    } else if (user === weather) {
      const day = state.active?.days[1];
      if (!day?.date) message = reply({ action: 'clarify', reply: 'На какую дату нужен прогноз?' });
      else if (last.role !== 'tool') message = tool('weather', 'get_weather', { location: day.weatherLocation, date: day.date });
      else {
        const result = JSON.parse(last.content);
        message = reply({ action: 'chat', reply: 'Прогноз на **' + result.date + '**: ' + result.temperature + ' °C.' });
      }
    } else message = reply({ action: 'chat', reply: state.active ? 'Активный маршрут есть.' : 'В этом чате пока нет маршрута.' });
    return Response.json({ choices: [{ message }] });
  } });
  return createApp({ config, complete, webFetch: search, findPlaces: fixtureSearch(), fetchImpl: (url, options) => {
    calls.push({ provider: 'Open-Meteo', url: String(url) });
    return fixtureWeather(url, options);
  }, now: () => TEST_DATE, store: createTripStore(directory) });
}
