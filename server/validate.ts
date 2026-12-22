/** Request validation for the saves API. Throws HttpError with a message that is safe to show to the client. */

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export const KEY_RE = /^hydro\.[A-Za-z0-9._-]{1,64}$/;
export const MAX_VALUE_CHARS = 200_000;
export const MAX_KEYS_PER_REQUEST = 100;
export const MAX_KEYS_PER_USER = 300;
export const MAX_FUTURE_MS = 86_400_000;

export interface SaveEntry {
  value: string | null;
  updatedAt: number;
}

const show = (k: string): string => JSON.stringify(k.length > 40 ? `${k.slice(0, 40)}...` : k);

export function validateSaves(body: unknown, now: number): Array<[string, SaveEntry]> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new HttpError(400, 'Body must be a JSON object like {"saves": {...}}');
  }
  const saves = (body as { saves?: unknown }).saves;
  if (typeof saves !== 'object' || saves === null || Array.isArray(saves)) {
    throw new HttpError(400, '"saves" must be an object mapping keys to {value, updatedAt}');
  }
  const entries = Object.entries(saves);
  if (entries.length > MAX_KEYS_PER_REQUEST) {
    throw new HttpError(400, `Too many keys in one request (max ${MAX_KEYS_PER_REQUEST})`);
  }
  return entries.map(([key, raw]) => {
    if (!KEY_RE.test(key)) {
      throw new HttpError(400, `Invalid key ${show(key)}: must match ${KEY_RE.source}`);
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new HttpError(400, `Entry for ${show(key)} must be an object {value, updatedAt}`);
    }
    const { value, updatedAt } = raw as { value?: unknown; updatedAt?: unknown };
    if (value !== null && typeof value !== 'string') {
      throw new HttpError(400, `value for ${show(key)} must be a string or null`);
    }
    if (typeof value === 'string' && value.length > MAX_VALUE_CHARS) {
      throw new HttpError(400, `value for ${show(key)} is too long (max ${MAX_VALUE_CHARS} characters)`);
    }
    if (typeof value === 'string' && !(value as string & { isWellFormed(): boolean }).isWellFormed()) {
      throw new HttpError(400, `value for ${show(key)} is not valid Unicode text`);
    }
    if (typeof updatedAt !== 'number' || !Number.isInteger(updatedAt) || updatedAt < 0) {
      throw new HttpError(400, `updatedAt for ${show(key)} must be a non-negative integer (milliseconds)`);
    }
    if (updatedAt > now + MAX_FUTURE_MS) {
      throw new HttpError(400, `updatedAt for ${show(key)} is more than a day in the future; check the device clock`);
    }
    return [key, { value, updatedAt }];
  });
}

/** Query-string integer: digits only. `clamp` limits silently, otherwise out-of-range values are a 400. */
export function intParam(v: unknown, name: string, def: number, min: number, max: number, clamp: boolean): number {
  if (v === undefined) return def;
  if (typeof v !== 'string' || !/^[0-9]{1,15}$/.test(v)) throw new HttpError(400, `"${name}" must be a non-negative integer`);
  const n = Number(v);
  if (clamp) return Math.min(max, Math.max(min, n));
  if (n < min || n > max) throw new HttpError(400, `"${name}" must be between ${min} and ${max}`);
  return n;
}
