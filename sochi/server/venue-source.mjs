import { createHash } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { request } from 'node:https';
import { regions } from '../shared/catalog.mjs';
import { placeSchema, point } from '../shared/itinerary.mjs';

const normalize = (value) => value.toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\d]+/gu, ' ').trim();
const compact = (value) => normalize(value).replaceAll(' ', '');
const transliteration = Object.fromEntries([... 'абвгдежзийклмнопрстуфхцчшщъыьэюя'].map((letter, index) => [letter,
  'a b v g d e zh z i i k l m n o p r s t u f kh ts ch sh shch - y - e yu ya'.split(' ')[index],
]));
const transliterate = (value) => normalize(value).replace(/[а-я]/gu, (letter) => transliteration[letter] === '-' ? '' : transliteration[letter]);
const plain = (value) => value.replace(/<[^>]*>/gu, ' ').replace(/&(?:nbsp|laquo|raquo|quot);|&#160;/gu, ' ')
  .replace(/&ndash;|&#8211;/gu, '–').replace(/&#8381;/gu, '₽')
  .replace(/\s+/gu, ' ').trim();
export const pageText = (html) => plain(html.replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)\s*>/giu, ' '));

function publicAddress(address) {
  const [a, b, c] = address.split('.').map(Number);
  return a > 0 && a < 224 && a !== 10 && a !== 127 &&
    !(a === 100 && b >= 64 && b < 128) && !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b < 32) &&
    !(a === 192 && (b === 168 || b === 0 || b === 88 && c === 99)) &&
    !(a === 198 && (b === 18 || b === 19 || b === 51)) && !(a === 203 && b === 0 && c === 113);
}

export async function readVenuePage(url) {
  // Requests originate from model or user data. Pin the verified public address, retain TLS hostname checks and never follow redirects.
  const resolver = new Resolver({ timeout: 1800, tries: 1 });
  const addresses = await resolver.resolve4(url.hostname);
  if (!addresses.length || !addresses.every(publicAddress)) throw new Error('Public venue host required');
  return new Promise((resolve, reject) => {
    const operation = request(url, {
      method: 'GET', family: 4, signal: AbortSignal.timeout(5500),
      headers: { Accept: 'text/html', 'User-Agent': 'SOCHI.AI/1.0 (venue source verification)' },
      lookup: (_name, options, done) => {
        if (options.all) done(null, [{ address: addresses[0], family: 4 }]);
        else done(null, addresses[0], 4);
      },
    }, (reply) => {
      if (reply.statusCode !== 200 || !reply.headers['content-type']?.includes('html')) {
        reply.resume();
        reject(new Error('Venue page unavailable'));
        return;
      }
      let bytes = 0;
      const chunks = [];
      reply.on('error', reject);
      reply.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > 1500000) reply.destroy(new Error('Venue page is too large'));
        else chunks.push(chunk);
      });
      reply.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    operation.on('error', reject);
    operation.end();
  });
}

function readBusiness(html, name) {
  for (const [, json] of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/giu)) {
    let list;
    try {
      const data = JSON.parse(json);
      list = Array.isArray(data) ? data : data?.['@graph'] ?? [data];
    } catch { continue; }
    if (!Array.isArray(list)) continue;
    const match = list.find((item) => typeof item?.name === 'string' && normalize(item.name).includes(normalize(name)) &&
      (item.address?.streetAddress || item.geo?.latitude));
    if (match) return match;
  }
}

function personRange(body, source) {
  const amounts = [...body.matchAll(/(?:на 1 человека|за (?:одного )?человека)\s*[:—–]?\s*(\d{1,3}(?: \d{3})*|\d{4,6})(?:\s*[-–—]\s*(\d{1,3}(?: \d{3})*|\d{4,6}))?\s*₽/giu)]
    .flatMap(([, from, to]) => [from, to].filter(Boolean).map((value) => Number(value.replaceAll(' ', ''))));
  return amounts.length ? { from: Math.min(...amounts), to: Math.max(...amounts), source } : undefined;
}

async function publishedRange(html, body, url, readPage) {
  const inPage = personRange(body, url.href);
  if (inPage) return inPage;
  for (const [, href, label] of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/giu)) {
    if (!/тариф|^цены$/iu.test(plain(label))) continue;
    try {
      const link = new URL(href, url);
      if (link.origin !== url.origin || link.pathname === url.pathname || link.search || link.pathname.length > 180) continue;
      link.hash = '';
      return personRange(pageText(await readPage(link)), link.href);
    } catch { return undefined; }
  }
}

export async function verifyVenue({ officialUrl, expectedName, region }, readPage = readVenuePage) {
  if (!officialUrl || !expectedName) return;
  let url;
  try {
    url = new URL(officialUrl);
    if (url.protocol !== 'https:' || !/^[a-z0-9][a-z0-9.-]+\.[a-z][a-z0-9-]+$/iu.test(url.hostname) ||
        url.username || url.password || url.port || url.search || url.pathname.length > 180) return;
    url.hash = '';
    const html = await readPage(url);
    const heading = [...html.matchAll(/<(?:title|h1)\b[^>]*>([\s\S]*?)<\/(?:title|h1)\s*>/giu)].map(([, value]) => plain(value)).join(' ');
    const body = pageText(html);
    const localName = compact(regions[region].name);
    const identity = normalize(expectedName);
    if (identity.length < 3 || !(' ' + transliterate(heading) + ' ').includes(' ' + transliterate(expectedName) + ' ') || !compact(body).includes(localName)) return;
    const item = readBusiness(html, expectedName);
    const coordinates = point.safeParse({ lat: Number(item?.geo?.latitude), lng: Number(item?.geo?.longitude) }).data;
    const [lat, lng] = regions[region].center;
    const localPoint = coordinates && Math.hypot((coordinates.lat - lat) * 111, (coordinates.lng - lng) * 81) <= 7 ? coordinates : undefined;
    return placeSchema.safeParse({
      id: 'web-' + createHash('sha256').update(url.href + '|' + identity).digest('hex').slice(0, 28),
      name: item?.name ?? expectedName, region, kinds: ['activity'], aliases: [expectedName],
      point: localPoint, address: item?.address?.streetAddress, source: url.href, website: url.href,
      publishedRange: await publishedRange(html, body, url, readPage),
    }).data;
  } catch {
    return undefined;
  }
}

