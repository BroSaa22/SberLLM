import express from 'express';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { createGigaChatClient, getConfig, ProviderError } from './gigachat.mjs';
import { CATALOG, componentSchema, requestSchema, VERSION } from '../shared/contract.mjs';
import { createSochiAgent } from './agent.mjs';
import { createTripStore } from './store.mjs';
import { createTripPlanner, SearchError } from './trip.mjs';
import { runTool } from './tools.mjs';
import { venues, venuesById } from './venues.mjs';
import { templates } from '../shared/templates.mjs';

const catalogComponents = Object.fromEntries(componentSchema.options.flatMap((option) => {
  const { $schema, ...schema } = z.toJSONSchema(option);
  const component = schema.properties.component;
  return (component.enum ?? [component.const]).map((name) => [name, {
    ...schema, properties: { ...schema.properties, component: { const: name } },
  }]);
}));
const catalog = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: CATALOG, catalogId: CATALOG, components: catalogComponents,
  $defs: {
    anyComponent: { oneOf: Object.keys(catalogComponents).map((name) => ({ $ref: '#/components/' + name })) },
    anyFunction: { not: {} },
  },
};
const configForSochi = () => getConfig({ ...process.env, APP_MODE: process.env.SOCHI_APP_MODE ?? process.env.APP_MODE });

export function createApp({ config = configForSochi(), complete = createGigaChatClient(config), fetchImpl, webFetch, findPlaces, now, store = createTripStore() } = {}) {
  const app = express();
  app.disable('x-powered-by');
  const agent = createSochiAgent({ config, complete, fetchImpl, webFetch, findPlaces, now, store });

  app.use('/api', express.json({ limit: '128kb' }));
  app.get('/api/status', (_req, res) => res.json({
    mode: config.mode, model: config.mode === 'gigachat' ? config.model : null,
    ready: config.mode === 'gigachat' && Boolean(config.apiKey),
  }));
  app.get('/api/a2ui/catalog', (_req, res) => res.json(catalog));
  let templatePreviews;
  app.get('/api/venues', async (_req, res) => {
    const planner = createTripPlanner((name, args) => runTool(name, args, {}));
    templatePreviews ??= Promise.all(templates.map(async (template) => ({
      ...template, cost: (await planner.fromTemplate(template, venuesById)).cost,
    }))).catch((error) => { templatePreviews = undefined; throw error; });
    res.json({ venues, templates: await templatePreviews });
  });
  app.delete('/api/chats/:id', async (req, res) => {
    const id = z.uuid().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: 'Некорректный идентификатор чата.' });
    await store.withChat(id.data, (_state, _save, remove) => remove());
    return res.sendStatus(204);
  });
  app.post('/api/chat', async (req, res) => {
    const input = requestSchema.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Проверьте текст сообщения и данные чата.' });
    return res.json(await agent(input.data));
  });
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Метод API не найден.' }));
  const dist = fileURLToPath(new URL('../dist/', import.meta.url));
  if (existsSync(dist)) {
    app.use(express.static(dist));
  }
  app.use((error, _req, res, _next) => {
    if (error instanceof SearchError) return res.status(503).json({ error: error.message });
    if (error instanceof ProviderError) return res.status(error.status).json({ error: error.message });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Ожидался JSON.' });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Сообщение слишком длинное.' });
    console.error('Ошибка планировщика:', error.name, error.issues?.map(({ path, message }) => [path, message]) ?? error.message);
    return res.status(500).json({});
  });
  return app;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const port = Number(process.env.SOCHI_PORT || 8790);
  const config = configForSochi();
  const store = createTripStore(resolve(process.env.SOCHI_STORAGE_DIR ?? 'sochi/.storage'));
  createApp({ config, store }).listen(port, '127.0.0.1', (error) => {
    if (error) {
      console.error('Не удалось запустить SOCHI.AI:', error.message);
      process.exitCode = 1;
      return;
    }
    console.log('SOCHI.AI http://127.0.0.1:' + port + ' · ' + config.mode + ' · A2UI ' + VERSION);
  });
}

