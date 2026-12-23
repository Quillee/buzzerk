export function buildJoinUrl(host: string, baseUrl: string): string {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return `${host}${base}join`;
}
