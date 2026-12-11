import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../server/index.mjs';
import { CATALOG, readPlan } from '../shared/contract.mjs';
import { runTool } from '../server/tools.mjs';

const request = 'Спланируй два дня в Эсто-Садке: подъёмник, прогулка с красивыми видами и кафе. Бюджет 30000';
const revision = 'Измени день 1: добавь пк клуб и посчитай стоимость всех родов деятельности';

test('local catalog, all six templates and the Esto-Sadok edit work without provider calls', async (t) => {
  const unexpected = () => assert.fail('Unexpected provider call');
  const app = createApp({ config: { mode: 'gigachat' }, complete: unexpected, webFetch: unexpected, fetchImpl: unexpected });
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const send = async (chatId, message) => {
    const response = await fetch(base + '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId, message, supportedCatalogIds: [CATALOG] }) });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body;
  };
  const post = async (chatId, message) => {
    const body = await send(chatId, message);
    assert.equal(body.format, 'a2ui', JSON.stringify(body));
    return readPlan(body.payload);
  };
  const data = await (await fetch(base + '/api/venues')).json();
  assert.ok(data.venues.length >= 100);
  assert.equal(data.templates.length, 6);
  for (const template of data.templates) {
    const preview = await post(randomUUID(), 'Открой маршрут «' + template.title + '»');
    assert.equal(preview.cost, template.cost);
    assert.ok(preview.expenses.every(({ amount }) => amount !== null));
  }
  const chatId = randomUUID();
  const initial = await post(chatId, request);
  assert.equal(initial.context.budget, 30000);
  assert.equal(initial.context.guests, 2);
  assert.ok(initial.days.every(({ stops }) => stops.some(({ kind }) => kind === 'cafe')));
  assert.ok(initial.days[0].stops.some(({ kind, place }) => kind === 'lift' && place.viewpoint));
  assert.ok(initial.days[1].stops.some(({ kind }) => kind === 'walk'));

  const edited = await post(chatId, revision);
  assert.deepEqual(edited.days[1], initial.days[1]);
  assert.ok(initial.days[0].stops.every(({ id }) => edited.days[0].stops.some((stop) => stop.id === id)));
  const club = edited.days[0].stops.find(({ place }) => place?.id === 'colizeum');
  assert.equal(club.duration, 90);
  assert.equal(edited.expenses.find(({ id }) => id === club.id).amount, 1200);
  assert.ok(edited.expenses.every(({ amount }) => amount !== null));
  assert.ok(edited.cost < edited.context.budget);
  assert.equal((await post(chatId, 'Обнови цены')).cost, edited.cost);
  const threeGuests = await post(chatId, 'Нас трое');
  assert.equal(threeGuests.context.guests, 3);
  assert.equal(threeGuests.expenses.find(({ id }) => id === club.id).amount, 1800);

  const rosaChat = randomUUID();
  const rosa = await post(rosaChat, 'Открой маршрут «Роза Пик и Мзымта»');
  const withoutClub = await post(rosaChat, 'удали пк клуб');
  assert.deepEqual(withoutClub.days[0], rosa.days[0]);
  assert.ok(withoutClub.days[1].stops.every(({ place }) => place?.id !== 'colizeum'));
  assert.equal(withoutClub.cost, rosa.cost - 1200);

  const museumChat = randomUUID();
  const polyana = await post(museumChat, 'Открой маршрут «Тихая сторона гор»');
  const answer = await send(museumChat, 'когда был основан музей красной поляны');
  assert.equal(answer.format, 'markdown');
  assert.match(answer.payload, /1960.*65\.sochi-schools\.ru/u);
  assert.equal((await post(museumChat, 'Покажи смету')).id, polyana.id);
});

test('venue search is local and weather still calls the forecast provider', async () => {
  const options = { localCatalog: true, now: '2026-12-11',
    webFetch: () => assert.fail('Venue lookup attempted to use Tavily'),
    fetchImpl: async (url) => {
      assert.equal(url.hostname, 'api.open-meteo.com');
      return Response.json({ daily: { time: ['2026-12-12'], temperature_2m_max: [6] } });
    } };
  const matches = await runTool('search_catalog', { region: 'esto', query: 'ПК-клуб' }, options);
  assert.equal(matches.places[0].id, 'colizeum');
  const blocked = await runTool('search_web', { query: 'Цены компьютерного клуба в Эсто-Садке' }, options);
  assert.equal(blocked.status, 'unavailable');
  const forecast = await runTool('get_weather', { location: { lat: 43.68, lng: 40.26 }, date: '2026-12-12' }, options);
  assert.equal(forecast.status, 'forecast');
});
