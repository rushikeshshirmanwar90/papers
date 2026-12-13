import { HttpError } from '@/lib/http';

// Where the local Ollama model is and how it is asked, shared by the on-demand explanations
// (explain.ts, in the API) and the test topic briefs (lib/topic-briefs.ts, in the worker).

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
// On a CPU-only machine reading the prompt alone can take two minutes or more, and
// its speed varies with load: the limit catches a stuck model, not a slow one.
export const GENERATION_TIMEOUT_MS = 300_000;
// Keeps the model loaded between requests; reloading it takes as long as an answer.
export const KEEP_ALIVE = '30m';

// The model may run on this machine or on our own server over a private network (LAN or a Tailscale
// 100.64.0.0/10 address), never on a public host, so prompts stay inside infrastructure we control.
export function isPrivateHost(hostname: string) {
  if (LOOPBACK.has(hostname)) return true;
  const v4 = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)?.slice(1).map(Number);
  if (v4) {
    const [a, b] = v4;
    return v4.every(n => n <= 255) && (a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127));
  }
  if (/^\[f[cd][0-9a-f]{0,2}:/i.test(hostname)) return true; // IPv6 unique local (fc00::/7), Tailscale's included
  // A one-word name such as "ollama" is a Docker Compose service on this machine: no public DNS name has no dot.
  return /^[a-z](?:[a-z0-9-]*[a-z0-9])?$/i.test(hostname);
}
// CPU threads per generation. Unset, Ollama uses every core it sees, which on a box shared with the
// API (and inside a CPU-capped container) is too many: set it to the cores Ollama may have.
export function threads() {
  const n = Number(process.env.AI_LEARNING_OLLAMA_THREADS);
  return Number.isInteger(n) && n > 0 ? { num_thread: n } : {};
}
export function endpoint() {
  const url = new URL(process.env.AI_LEARNING_OLLAMA_URL || 'http://127.0.0.1:11434');
  if (!isPrivateHost(url.hostname) || !['http:', 'https:'].includes(url.protocol)) throw new HttpError(503, 'Study explanations are not available right now.');
  return url;
}
