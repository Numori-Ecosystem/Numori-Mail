/**
 * `$fetch` against the Numori account API, as in Numori Clips.
 *
 * In development and on the web the API is the same origin, so paths stay
 * relative. Packaged desktop and phone builds have no server of their own
 * (app:// and capacitor:// origins), so NUXT_PUBLIC_API_BASE names it; the
 * desktop CSP allows exactly that origin (electron/csp.js).
 */
export const useApi = () => {
  const apiBase = useApiBase()
  const apiFetch = (path, opts = {}) => $fetch(`${apiBase}${path}`, opts)
  return { apiFetch }
}
