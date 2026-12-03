/** A base URL includes the API prefix, for example /v1. */
export function normalizeApiBaseUrl(baseUrl: string): string {
  try {
    const url = new URL(baseUrl.trim())
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return ''
    return url.href.replace(/\/+$/, '')
  } catch {
    return ''
  }
}

export function apiKeySecret(baseUrl: string): string {
  const url = normalizeApiBaseUrl(baseUrl)
  return url ? `api.key:${url}` : ''
}
