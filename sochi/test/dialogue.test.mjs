import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CATALOG, readPlan, responseSchema } from '../shared/contract.mjs';
import { recentTurns, converse } from '../server/dialogue.mjs';
import { createApp } from '../server/index.mjs';
import { createTripStore } from '../server/store.mjs';
import { addVisitPrice } from '../server/visit-prices.mjs';
import { estimatedExpenses } from '../shared/itinerary.mjs';
import { chatFixture, rain, concerts, family, dates, revision, weather, sourceUrl } from '../test-support/chat-fixture.mjs';
import { fixtureSearch, fixtureWeather, TEST_DATE } from '../test-support/fixtures.mjs';

async function listen(app) {
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  return {
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
    async delete(chatId) {
      return fetch('http://127.0.0.1:' + server.address().port + '/api/chats/' + chatId, { method: 'DELETE' });
    },
    async post(body) {
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: randomUUID(), supportedCatalogIds: [CATALOG], ...body }),
      });
      const data = await response.json();
      return response.ok ? responseSchema.parse(data) : { status: response.status, ...data };
    },
  };
}

test('adding a restaurant and raising the budget in a day card returns A2UI', async (t) => {
  const server = await listen(createApp({
    config: { mode: 'gigachat', model: 'GigaChat-test' },
    complete: async () => assert.fail('The card edit should work without GigaChat'),
  }));
  t.after(() => server.close());
  for (const message of [
    'Измени день 1: добавь ресторанов и увелич бюджет до 10000',
    'Измени день 1: добавь ресторан и бюджет теперь 10000',
  ]) {
    const chatId = randomUUID();
    const send = (message) => server.post({ chatId, focusedDay: 0, message });
    const initial = readPlan((await send('Открой маршрут «Стадионы и скорость»')).payload);
    const response = await send(message);
    assert.equal(response.format, 'a2ui', JSON.stringify(response));
    const updated = readPlan(response.payload);
    const stops = updated.days[0].stops;
    assert.equal(updated.days.length, 1);
    assert.equal(updated.context.budget, 10000);
    assert.equal(updated.context.guests, 2);
    assert.deepEqual(stops.slice(0, -1).map(({ id }) => id), initial.days[0].stops.map(({ id }) => id));
    assert.equal(stops.at(-1).place.id, '5642-sirius');
    assert.equal(updated.cost, 9700);
  }
});

test('a card saves karting, a named removal and the trip budget in one API response', async (t) => {
  const unexpected = () => assert.fail('This catalog edit should work without a provider');
  const server = await listen(createApp({
    config: { mode: 'gigachat' }, complete: unexpected, webFetch: unexpected, fetchImpl: unexpected,
  }));
  t.after(() => server.close());
  for (const [instruction, total, guests, hasLunch] of [
    ['добавь картинг, бюджет на отдых 10000', 8700, 2, true],
    ['добавь картинг, убери La Luna, нас трое, бюджет на отдых 10000', 7650, 3, false],
  ]) {
    const chatId = randomUUID();
    const send = (message) => server.post({ chatId, focusedDay: 0, message });
    await send('Открой маршрут «Стадионы и скорость»');
    const response = await send('Измени день 1: ' + instruction);
    assert.equal(response.format, 'a2ui', JSON.stringify(response));
    const updated = readPlan(response.payload);
    assert.equal(updated.cost, total);
    assert.equal(updated.context.budget, 10000);
    assert.equal(updated.context.guests, guests);
    const karting = updated.days[0].stops.find(({ place }) => place?.id === 'karting');
    assert.ok(karting);
    assert.equal(updated.expenses.find(({ id }) => id === karting.id).amount, 1700 * guests);
    assert.equal(updated.days[0].stops.some(({ place }) => place?.id === 'la-luna'), hasLunch);
    assert.deepEqual(readPlan((await send('Покажи смету')).payload), updated);
  }
});

test('a named planetarium edit saves both map points and the expense in the A2UI route', async (t) => {
  const unexpected = () => assert.fail('This catalog edit should work without a provider');
  const server = await listen(createApp({
    config: { mode: 'gigachat' }, complete: unexpected, webFetch: unexpected, fetchImpl: unexpected,
  }));
  t.after(() => server.close());
  const chatId = randomUUID();
  const send = (message) => server.post({ chatId, focusedDay: 0, message });
  await send('Открой маршрут «Стадионы и скорость»');
  const before = readPlan((await send('Измени день 1: добавь картинг, бюджет теперь 9500')).payload);
  const edit = 'добавь Планетарий «Сириус» — 850 ₽/чел → 1 700 ₽ (+400 ₽)\nувеличь бюджет на него';
  const updated = readPlan((await send(edit)).payload);
  const stops = updated.days[0].stops;
  assert.equal(stops.length, before.days[0].stops.length + 1);
  const planetarium = stops.find(({ place }) => place.id === 'sirius-planet');
  assert.ok(planetarium?.place.point);
  assert.ok(stops.find(({ place }) => place.id === 'karting')?.place.point);
  assert.equal(updated.expenses.find(({ id }) => id === planetarium.id).amount, 1300);
  assert.equal(updated.cost, 10000);
  assert.equal(updated.context.budget, 10000);
  assert.deepEqual(readPlan((await send(edit)).payload), updated);
  assert.deepEqual(readPlan((await send('пришли это в формате a2ui')).payload), updated);
  assert.deepEqual(readPlan((await send('Измени день 1: потрать бюджет  до конца')).payload), updated);
});

test('day budget additions use local prices and return a saved A2UI card on the first request', async (t) => {
  const unexpected = () => assert.fail('Budget additions should work without network calls');
  const server = await listen(createApp({
    config: { mode: 'gigachat' }, complete: unexpected, fetchImpl: unexpected, webFetch: unexpected,
  }));
  t.after(() => server.close());

  for (const [message, count] of [
    ['Измени день 1: добавь ресторан и упрись в лимит бюджета по максимуму', 1],
    ['добавь любой интересный досуг чтобы дойти до 10000 за день', 2],
    ['добавь разнообразный досуг в установленный лимит', 2],
    ['добавь несколько разных развлечений', 2],
  ]) {
    const chatId = randomUUID();
    const send = (message, requestId) => server.post({ chatId, message, requestId });
    await send('Открой маршрут «Стадионы и скорость»');
    const initial = readPlan((await send('Бюджет 10000')).payload);
    assert.equal(initial.cost, 5300);
    const requestId = randomUUID();
    const response = await send(message, requestId);
    assert.equal(response.format, 'a2ui', JSON.stringify(response));
    const updated = readPlan(response.payload);
    assert.equal(updated.cost, count === 1 ? 9700 : 10000);
    assert.match(response.payload.summary, count === 1 ? /300/u : /До лимита \*\*0/u);
    const additions = updated.days[0].stops.slice(initial.days[0].stops.length);
    assert.equal(additions.length, count);
    assert.equal(new Set(additions.map(({ kind }) => kind)).size, count);
    for (const { id, place } of additions) {
      assert.match(response.payload.summary, new RegExp(place.name, 'u'));
      assert.ok(updated.expenses.some((expense) => expense.id === id && expense.amount != null));
    }
    assert.deepEqual(updated.days[0].stops.slice(0, -count).map(({ id }) => id), initial.days[0].stops.map(({ id }) => id));
    assert.deepEqual(await send(message, requestId), response);
    assert.equal(readPlan((await send('Обнови цены')).payload).id, updated.id);
  }
});

test('adding a second day with a cable car returns an updated A2UI route and estimate', async (t) => {
  const server = await listen(createApp({
    config: { mode: 'gigachat', model: 'GigaChat-test' },
    complete: async ({ messages }) => {
      assert.equal(messages.at(-1).content, '20000');
      return { content: 'Принял: бюджет **20 000 ₽** на поездку (2 чел.). Хотите добавить второй день?' };
    },
    now: () => TEST_DATE,
  }));
  t.after(() => server.close());
  const chatId = randomUUID();
  const send = (message) => server.post({ chatId, focusedDay: 0, message });
  const initial = readPlan((await send('Открой маршрут «Стадионы и скорость»')).payload);
  assert.equal((await send('20000')).format, 'markdown');
  const response = await send('второй день, канатную дорогу в Красной Поляне или ужин вместо кафе');
  assert.equal(response.format, 'a2ui', JSON.stringify(response));
  const updated = readPlan(response.payload);
  assert.equal(updated.days.length, 2);
  assert.deepEqual(updated.days[0], initial.days[0]);
  assert.equal(updated.days[1].region, 'esto');
  assert.ok(updated.days[1].stops.some(({ kind, place }) => kind === 'lift' && place));
  assert.equal(updated.context.guests, 2);
  assert.equal(updated.context.budget, 20000);
  assert.ok(updated.cost > initial.cost && updated.cost <= updated.context.budget);
  assert.deepEqual(readPlan((await send('Покажи смету')).payload).days, updated.days);
});

test('ordinary chat endpoint: Markdown, Tavily, A2UI, reload, scoped edit, forecast and isolated chat', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'sochi-dialogue-'));
  const calls = [];
  let tavilyStatus = 200;
  let modelStatus = 200;
  const start = () => listen(chatFixture({ directory, calls, tavilyStatus: () => tavilyStatus, modelStatus: () => modelStatus }));
  let server = await start();
  t.after(async () => { await server.close(); await rm(directory, { recursive: true, force: true }); });
  const chatId = randomUUID();
  const send = (message, extra) => server.post({ chatId, message, ...extra });

  assert.match((await send(rain)).payload, /крытый музей/u);
  assert.ok(calls.every(({ provider }) => provider !== 'Tavily'));
  assert.ok((await send(concerts)).payload.includes(sourceUrl));
  assert.equal(calls.find(({ provider }) => provider === 'Tavily').body.query, 'Афиша концерты Сочи 12 декабря 2026 организатор');
  const initial = await send(family);
  assert.equal(initial.format, 'a2ui');
  assert.equal(readPlan(initial.payload).days.length, 2);
  assert.match((await send(weather)).payload, /какую дату/u);
  const before = readPlan((await send(dates)).payload);
  assert.ok(before.days[1].stops.some(({ kind }) => kind === 'walk'), JSON.stringify(before.days[1]));
  const secondChat = randomUUID();
  await server.post({ chatId: secondChat, message: family });
  const budgetChange = await server.post({ chatId: secondChat, focusedDay: 0,
    message: 'бюджет на поездку 20000 на двоих, добавь досуг' });
  assert.equal(budgetChange.format, 'a2ui', JSON.stringify(budgetChange));
  const budgetPlan = readPlan(budgetChange.payload);
  assert.equal(budgetPlan.context.budget, 20000);
  assert.equal(budgetPlan.context.guests, 2);
  assert.ok(budgetPlan.context.required.includes('culture'));
  const cardChange = await server.post({ chatId: secondChat, focusedDay: 1, message: 'Измени день 1: добавь кафе' });
  assert.equal(cardChange.format, 'a2ui', JSON.stringify(cardChange));
  assert.deepEqual(readPlan(cardChange.payload).days[1], budgetPlan.days[1]);
  assert.equal((await server.delete(secondChat)).status, 204);
  assert.equal((await server.delete(secondChat)).status, 204);
  const restart = await server.post({ chatId: secondChat, message: family });
  assert.equal(restart.format, 'a2ui');
  assert.equal(readPlan(restart.payload).context.budget, undefined);
  await server.close();
  server = await start();

  const requestId = randomUUID();
  const revised = await send(revision, { requestId });
  assert.equal(revised.format, 'a2ui', JSON.stringify(revised));
  const after = readPlan(revised.payload);
  assert.deepEqual(after.days[0], before.days[0]);
  assert.deepEqual(after.context, before.context);
  assert.ok(after.days[1].stops.some(({ kind }) => kind === 'culture'));
  assert.ok(!after.days[1].stops.some(({ kind }) => kind === 'walk'));
  const beforeRetry = calls.length;
  assert.deepEqual(await send(revision, { requestId }), revised);
  assert.equal(calls.length, beforeRetry);
  const history = calls.findLast(({ provider }) => provider === 'GigaChat').body.messages;
  assert.ok(history.some(({ role, content }) => role === 'assistant' && content.includes('Тестовый музей')));
  const forecast = await send(weather);
  assert.match(forecast.payload, /2026-12-13.*12 °C/u);
  assert.doesNotMatch(forecast.payload, /open-meteo\.com/iu);
  const weatherRequest = new URL(calls.findLast(({ provider }) => provider === 'Open-Meteo').url);
  assert.equal(weatherRequest.searchParams.get('start_date'), '2026-12-13');
  assert.equal(Number(weatherRequest.searchParams.get('latitude')), after.days[1].stops[0].place.point.lat);

  tavilyStatus = 432;
  assert.match((await send(concerts)).payload, /Tavily сейчас недоступен/u);
  tavilyStatus = 201;
  assert.match((await send(concerts)).payload, /не вернул источников/u);
  assert.match((await server.post({ chatId: randomUUID(), message: 'У меня есть маршрут?' })).payload, /пока нет маршрута/u);

  modelStatus = 429;
  const retryId = randomUUID();
  assert.equal((await send(rain, { requestId: retryId })).status, 429);
  modelStatus = 200;
  assert.equal((await send(rain, { requestId: retryId })).format, 'markdown');
  const markdownPlan = await server.post({ chatId: randomUUID(), message: family, supportedCatalogIds: [] });
  assert.equal(markdownPlan.format, 'markdown');
  assert.match(markdownPlan.payload, /День 1.*Тестовый музей.*День 2/su);
});

test('garden route keeps its stops and returns the full updated A2UI card after a budget and leisure edit', async (t) => {
  const server = await listen(createApp({
    config: { mode: 'gigachat', model: 'GigaChat-test' },
    complete: async () => assert.fail('Этот запрос не требует вызова модели'),
    now: () => TEST_DATE,
  }));
  t.after(() => server.close());
  const chatId = randomUUID();
  const send = (message) => server.post({ chatId, message });
  const initial = readPlan((await send('Открой маршрут «Два дня среди садов»')).payload);
  const updated = await send('бюджет 15000, добавь досуг в карточку a2ui ит пришли полную версию мне');
  assert.equal(updated.format, 'a2ui', JSON.stringify(updated));
  const plan = readPlan(updated.payload);
  assert.equal(plan.context.budget, 15000);
  assert.equal(plan.context.guests, 2);
  assert.equal(plan.days.length, initial.days.length);
  assert.ok(plan.cost <= 15000);
  assert.ok(plan.days[1].stops.some(({ kind, place }) => kind === 'culture' && place));
  for (const [index, day] of initial.days.entries()) {
    for (const { id } of day.stops) assert.ok(plan.days[index].stops.some((stop) => stop.id === id));
  }
  assert.match((await send('кто твой разработчик')).payload, /подтверждённых сведений о разработчике/u);
  assert.match((await send('что ты можешь')).payload, /составлю или обновлю маршрут/u);
});

test('dated Krasnaya Polyana requests and conditional rain advice work without GigaChat', async (t) => {
  const server = await listen(createApp({
    config: { mode: 'gigachat', model: 'GigaChat-test' },
    complete: async () => assert.fail('Этот запрос не требует вызова модели'),
    now: () => TEST_DATE,
    fetchImpl: fixtureWeather,
  }));
  t.after(() => server.close());
  for (const template of [undefined, 'Тихая сторона гор']) {
    const chatId = randomUUID();
    const send = (message) => server.post({ chatId, message });
    if (template) await send('Открой маршрут «' + template + '»');
    const response = await send('собери маршрут 12-13 декабря на двоих на красной поляне, бюджет 20000');
    assert.equal(response.format, 'a2ui', JSON.stringify(response));
    const plan = readPlan(response.payload);
    assert.deepEqual(plan.days.map(({ date, region }) => [date, region]),
      [['2026-12-12', 'polyana'], ['2026-12-13', 'polyana']]);
    assert.ok(plan.days.every(({ stops }) => stops.some(({ place }) => place)));
    assert.equal(plan.context.guests, 2);
    assert.equal(plan.context.budget, 20000);
    assert.ok(plan.cost <= 20000);
  }
  const chatId = randomUUID();
  const send = (message) => server.post({ chatId, message });
  const before = readPlan((await send('Открой маршрут «Роза Пик и Мзымта»')).payload);
  const advice = await send('что делать если завтра во время отпуска пойдет дорждь');
  assert.equal(advice.format, 'markdown');
  assert.match(advice.payload, /Музей археологии Роза Хутор/u);
  assert.deepEqual(advice.source.tools, []);
  const after = readPlan((await send('покажи смету')).payload);
  assert.equal(after.id, before.id);
  assert.deepEqual(after.days.map(({ stops }) => stops.map(({ id }) => id)),
    before.days.map(({ stops }) => stops.map(({ id }) => id)));
});

test('a dated full-day request produces A2UI even when GigaChat is unavailable', async (t) => {
  const search = fixtureSearch();
  const server = await listen(createApp({
    config: { mode: 'gigachat', model: 'GigaChat-test' },
    complete: async () => assert.fail('Этот запрос не требует вызова модели'),
    findPlaces: (args) => args.kinds.includes('activity') ? {
      status: 'ok', places: [{
        id: args.expectedName ? 'arboretum' : 'game-club', region: args.region, kinds: ['activity'],
        name: args.expectedName ?? 'Тестовый клуб', source: sourceUrl,
      }],
    } : search(args),
    now: () => TEST_DATE,
    fetchImpl: fixtureWeather,
  }));
  t.after(() => server.close());
  const chatId = randomUUID();
  for (const message of ['/model', 'курс доллара к рублю']) {
    const response = await server.post({ chatId, message });
    assert.equal(response.format, 'markdown');
    assert.deepEqual(response.source.tools, []);
  }
  const response = await server.post({ chatId, message: 'спланируй на послезавтра отдых в сочи на двоих на весь день бюджет 10000 хотим в компьютерный клуб и ресторан, немного погулять, возможно дендрарий' });
  assert.equal(response.format, 'a2ui', JSON.stringify(response));
  const plan = readPlan(response.payload);
  assert.equal(plan.context.guests, 2);
  assert.equal(plan.context.budget, 10000);
  assert.equal(plan.days[0].date, '2026-12-13');
  assert.ok(plan.days[0].stops.some(({ kind }) => kind === 'walk'));
  assert.ok(plan.days[0].stops.some(({ meal, place, time }) => meal === 'dinner' && place && time >= '18:00'));
  assert.deepEqual(plan.days[0].stops.flatMap(({ activity }) => activity ?? []), ['Дендрарий', 'Компьютерный клуб']);
});

test('budget estimates use the correct venue source, party size and hourly duration', async () => {
  const menu = 'https://www.restoclub.ru/sochi/place/paluba-1/menu';
  const restaurant = { id: 'osm-node-813760643', name: 'Палуба Ресторан', kinds: ['cafe'], source: sourceUrl };
  const pricedRestaurant = await addVisitPrice(restaurant, {
    apiKey: 'fixture',
    readPage: async () => { throw new Error('Restaurant page unavailable'); },
    search: async () => ({ results: [
      { url: 'https://example.test/other-restaurant', description: 'Средний чек 5000' },
      { url: menu, description: 'Средний чек: 2 000' },
    ] }),
  });
  const club = await addVisitPrice({ id: 'club', kinds: ['activity'], source: 'https://langame.ru/example' }, {
    readPage: async () => 'Стоимость аренды <span>от 200</span> /час',
  });
  const estimates = estimatedExpenses({ context: { guests: 2 }, days: [{ stops: [
    { id: 'dinner', place: pricedRestaurant, duration: 55 },
    { id: 'gaming', place: club, duration: 90 },
  ] }] });
  assert.deepEqual(estimates.get('dinner'), { from: 4000, to: 4000, minimum: false, source: menu });
  assert.deepEqual(estimates.get('gaming'), { from: 600, to: 600, minimum: true, source: club.source });
});

test('feeds tool results back with matching IDs and blocks internal and malformed calls', async () => {
  let round = 0;
  const { command } = await converse({
    state: {}, input: { message: 'Поищи события' }, date: '2026-12-11', signal: AbortSignal.timeout(1000),
    run: async (name, args) => {
      assert.equal(name, 'search_web');
      assert.equal(args, null);
      return { error: 'invalid' };
    },
    complete: async ({ messages }) => {
      if (round++ === 0) return { role: 'assistant', content: null, tool_calls: [
        { id: 'one', function: { name: 'find_places', arguments: '{}' } },
        { id: 'two', function: { name: 'search_web', arguments: '{' } },
      ] };
      assert.equal(messages.at(-3).role, 'assistant');
      assert.deepEqual(messages.slice(-2).map(({ tool_call_id }) => tool_call_id), ['one', 'two']);
      assert.match(messages.at(-2).content, /недоступен/u);
      return { role: 'assistant', content: '{"action":"chat","reply":"Уточните дату."}' };
    },
  });
  assert.equal(command.action, 'chat');
});

test('history limits keep whole recent turns and skip unfinished messages', () => {
  const user = { role: 'user', content: '12345' };
  const assistant = { role: 'assistant', content: '6789' };
  assert.deepEqual(recentTurns([assistant, user, assistant, user, assistant, user], 8, 10), [user, assistant]);
});

test('a chat continues past its context window and recovers when the model keeps searching', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'sochi-long-chat-'));
  const chatId = randomUUID();
  const message = 'Расскажи об истории музея из моего маршрута';
  let keepSearching = true;
  const start = () => listen(createApp({
    config: { mode: 'gigachat' }, store: createTripStore(directory),
    complete: async ({ messages }) => {
      assert.match(messages[0].content, /Музей истории Красной Поляны/u);
      assert.ok(messages.filter(({ role }) => role === 'user').length <= 10);
      return keepSearching ? { role: 'assistant', tool_calls: [
        { id: randomUUID(), function: { name: 'search_catalog', arguments: '{"query":"музей"}' } },
      ] } : { role: 'assistant', content: 'Можно обсудить экспозицию музея.' };
    },
  }));
  let server = await start();
  t.after(async () => { await server.close(); await rm(directory, { recursive: true, force: true }); });
  const initial = readPlan((await server.post({ chatId, message: 'Открой маршрут «Тихая сторона гор»' })).payload);
  const exhausted = await server.post({ chatId, message });
  assert.equal(exhausted.format, 'markdown');
  assert.deepEqual(exhausted.source.tools, ['search_catalog']);
  assert.match(exhausted.payload, /Какое место/u);
  keepSearching = false;
  for (let turn = 0; turn < 30; turn++) {
    assert.match((await server.post({ chatId, message })).payload, /экспозицию/u);
  }
  await server.close();
  server = await start();
  assert.match((await server.post({ chatId, message })).payload, /экспозицию/u);
  assert.equal(readPlan((await server.post({ chatId, message: 'Покажи смету' })).payload).id, initial.id);
});
