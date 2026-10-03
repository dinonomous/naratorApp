const API_URL = process.env.NEXT_PUBLIC_API_URL;

// Every /v1 call carries the session cookie (cross-site to the API, so `include`). Returns the raw
// Response: callers branch on status codes (401 → sign in, 429 → retryAfter), which the API contract
// in apps/api/README.md defines per route.
export function api(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${API_URL}/v1${path}`, { credentials: "include", ...init });
}
