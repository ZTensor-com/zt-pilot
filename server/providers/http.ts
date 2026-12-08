import { ProviderError } from './types';

export type Fetch = typeof fetch;

export interface HttpOptions {
  fetch?: Fetch;
  timeoutMs?: number;
}

const WORDS: Record<number, [ProviderError['code'], string]> = {
  401: ['unauthorized', 'The token was rejected. It may have expired or been revoked.'],
  403: ['forbidden', 'This token is not allowed to read that.'],
  404: ['not-found', 'Not found, or this token cannot see it.'],
  429: ['rate-limited', 'The provider is rate limiting this token.'],
};

/** The most text taken from one file. A pom.xml is a few kilobytes, a big one tens; anything near this is not what was asked for. */
const MAX_TEXT = 256_000;

async function request(url: string, headers: Record<string, string>, options: HttpOptions, accept: string, tolerate404 = false): Promise<Response | null> {
  const doFetch = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await doFetch(url, { headers: { accept, ...headers }, signal: AbortSignal.timeout(options.timeoutMs ?? 15_000) });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new ProviderError('network', timedOut ? 'The provider took too long to answer.' : `Could not reach the provider (${(error as Error).message}).`);
  }
  if (tolerate404 && response.status === 404) return null;
  if (!response.ok) {
    let [code, message] = WORDS[response.status] ?? (['bad-response', `The provider answered ${response.status}.`] as [ProviderError['code'], string]);
    if (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0') [code, message] = WORDS[429];
    const retry = Number(response.headers.get('retry-after'));
    throw new ProviderError(code, message, Number.isFinite(retry) && retry > 0 ? retry : undefined);
  }
  return response;
}

/** GET one JSON document. Failures become a ProviderError with words a person can act on. */
export async function getJson<T>(url: string, headers: Record<string, string>, options: HttpOptions = {}): Promise<{ data: T; headers: Headers }> {
  const response = (await request(url, headers, options, 'application/json'))!;
  try {
    return { data: (await response.json()) as T, headers: response.headers };
  } catch {
    throw new ProviderError('bad-response', 'The provider sent something that is not JSON.');
  }
}

/** GET one text file. Null when it is not there (or is far too big to be the file wanted); other failures are a ProviderError. */
export async function getText(url: string, headers: Record<string, string>, options: HttpOptions = {}): Promise<string | null> {
  const response = await request(url, headers, options, 'text/plain', true);
  if (!response) return null;
  const text = await response.text();
  return text.length > MAX_TEXT ? null : text;
}

const NEXT = /<([^>]+)>;\s*rel="next"/;

/** Follow `Link: rel="next"` (GitHub and GitLab both send it) until `max` items are in hand. */
export async function getPaged<T>(url: string, headers: Record<string, string>, max: number, options: HttpOptions = {}, pick: (page: any) => T[] = (page) => page): Promise<T[]> {
  const all: T[] = [];
  let next: string | undefined = url;
  for (let pages = 0; next && all.length < max && pages < 20; pages++) {
    const page: { data: unknown; headers: Headers } = await getJson<unknown>(next, headers, options);
    all.push(...pick(page.data));
    next = NEXT.exec(page.headers.get('link') ?? '')?.[1];
  }
  return all.slice(0, max);
}
