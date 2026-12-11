import { z } from 'zod';

const DEFAULT_MODEL = 'GigaChat/GigaChat-4-708B-A41';
const CLOUD_URL = 'https://foundation-models.api.cloud.ru/v1/chat/completions';

export class ProviderError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const completionSchema = z.object({
  choices: z.array(z.object({
    message: z.object({
      content: z.string().nullish(),
      tool_calls: z.array(z.object({
        id: z.string().min(1),
        function: z.object({ name: z.string(), arguments: z.string().max(8000) }),
      })).max(8).optional(),
    }),
  })).min(1),
});

export function getConfig(env = process.env) {
  const mode = env.APP_MODE?.trim() || (env.GIGACHAT_API_KEY?.trim() ? 'gigachat' : 'demo');
  if (mode !== 'demo' && mode !== 'gigachat') throw new Error('APP_MODE должен быть demo или gigachat.');
  const configuredModel = env.GIGACHAT_MODEL?.trim();
  const model = configuredModel === 'GigaChat-4-708B-A41' ? DEFAULT_MODEL : configuredModel || DEFAULT_MODEL;
  if (mode === 'gigachat' && (!/gigachat/i.test(model) || model.length > 100)) {
    throw new Error('GIGACHAT_MODEL должен содержать идентификатор модели GigaChat из Cloud.ru.');
  }
  return { mode, model, apiKey: env.GIGACHAT_API_KEY?.trim(), tavilyApiKey: env.TAVILY_API_KEY?.trim(),
    placeSearchUrl: env.SOCHI_PLACE_SEARCH_URL?.trim() || undefined,
    placeSearchFallbackUrl: env.SOCHI_PLACE_SEARCH_FALLBACK_URL === '' ? null : env.SOCHI_PLACE_SEARCH_FALLBACK_URL?.trim() };
}

export function createGigaChatClient({ model, apiKey, fetchImpl = fetch }) {
  return async ({ messages, definitions, signal }) => {
    if (!apiKey) throw new ProviderError(503, 'Добавьте GIGACHAT_API_KEY в .env и перезапустите сервер.');
    let response;
    try {
      response = await fetchImpl(CLOUD_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages,
          temperature: 0.25,
          max_tokens: 2200,
          ...(definitions.length ? { tools: definitions, tool_choice: 'auto' } : {}),
        }),
        signal,
      });
    } catch (error) {
      if (signal?.aborted || error.name === 'TimeoutError') {
        throw new ProviderError(504, 'GigaChat не ответил вовремя. Попробуйте ещё раз.');
      }
      throw new ProviderError(502, 'Не удалось подключиться к Cloud.ru. Проверьте сеть и повторите запрос.');
    }
    if (!response.ok) {
      if ([401, 403].includes(response.status)) throw new ProviderError(503, 'Cloud.ru отклонил ключ или доступ к модели.');
      if (response.status === 429) throw new ProviderError(429, 'Cloud.ru отклонил запрос (HTTP 429). Повторите позже или проверьте лимиты ключа.');
      if (response.status === 404) throw new ProviderError(503, 'Модель не найдена. Проверьте GIGACHAT_MODEL в .env.');
      throw new ProviderError(502, `Cloud.ru вернул ошибку HTTP ${response.status}.`);
    }
    const payload = await response.json().catch(() => null);
    if (signal?.aborted) throw new ProviderError(504, 'GigaChat не ответил вовремя. Попробуйте ещё раз.');
    const parsed = completionSchema.safeParse(payload);
    if (!parsed.success) throw new ProviderError(502, 'Cloud.ru вернул ответ в неподдерживаемом формате.');
    const message = parsed.data.choices[0].message;
    return {
      role: 'assistant',
      content: message.content ?? null,
      ...(message.tool_calls?.length ? {
        tool_calls: message.tool_calls.map((call) => ({ ...call, type: 'function' })),
      } : {}),
    };
  };
}
