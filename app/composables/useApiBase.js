/**
 * The Numori account API's base URL: empty for same-origin (development),
 * the configured server for packaged builds (NUXT_PUBLIC_API_BASE).
 */
export const useApiBase = () => {
  const config = useRuntimeConfig()
  return config.public.apiBase || ''
}
