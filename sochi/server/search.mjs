import { z } from 'zod';

const resultSchema = z.object({
  title: z.string(), url: z.url({ protocol: /^https?$/ }).max(500), content: z.string(),
});
const plain = (value) => value.replace(/<[^>]*>/gu, '').replace(/&nbsp;/gu, ' ').replace(/&amp;/gu, '&').replace(/\s+/gu, ' ').trim();

export async function searchWeb(query, { apiKey, fetcher = fetch, signal }) {
  if (!apiKey) return { status: 'unavailable', reason: 'missing_key', results: [] };
  const timeout = AbortSignal.timeout(6000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const reply = await fetcher('https://api.tavily.com/search', {
      method: 'POST', signal: requestSignal,
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, search_depth: 'basic', max_results: 5, include_answer: false, include_raw_content: false }),
    });
    if ([429, 432, 433].includes(reply.status)) return { status: 'unavailable', reason: 'quota', results: [] };
    if (!reply.ok) return { status: 'unavailable', reason: 'provider', results: [] };
    const body = z.object({ results: z.array(z.unknown()) }).parse(await reply.json());
    const results = body.results.slice(0, 5).flatMap((item) => {
      const { data } = resultSchema.safeParse(item);
      if (!data) return [];
      const { title, url, content } = data;
      return [{ title: plain(title).slice(0, 150), url, description: plain(content).slice(0, 550) }];
    });
    return { status: results.length ? 'ok' : 'empty', results };
  } catch {
    return { status: 'unavailable', reason: requestSignal.aborted ? 'timeout' : 'provider', results: [] };
  }
}
