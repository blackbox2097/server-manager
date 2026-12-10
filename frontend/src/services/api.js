import axios from 'axios';

const api = axios.create({
  baseURL: '/api',
  timeout: 30000,
});

// CARD_STAGGER_V1: broj API zahteva u toku -- posle promene tenanta kartice ponovo izranjaju
// tek kad se zahtevi završe (useCardStagger u components/ui)
export const netActivity = { inflight: 0 };
const _netDone = () => { netActivity.inflight = Math.max(0, netActivity.inflight - 1); };

// Request interceptor — dodaj JWT
api.interceptors.request.use((config) => {
  netActivity.inflight += 1;
  // Importuj store dinamički da izbegnemo circular dependency
  const token = JSON.parse(localStorage.getItem('sm-auth') || '{}')?.state?.accessToken;
  if (token) config.headers.Authorization = `Bearer ${token}`;
  // I18N_V1: backend poruke (greske, testovi) na jeziku interfejsa
  config.headers['Accept-Language'] = document.documentElement.lang || 'en';
  return config;
});

// Response interceptor — automatski refresh pri 401
let isRefreshing = false;
let failedQueue  = [];

function processQueue(error, token = null) {
  failedQueue.forEach(({ resolve, reject }) => error ? reject(error) : resolve(token));
  failedQueue = [];
}

api.interceptors.response.use(
  (res) => { _netDone(); return res; },
  async (error) => {
    _netDone();
    const original = error.config;
    // RESTORE_V2: backend ne odgovara (ugasen/restartuje se) -> RestoreGate proverava da li traje restore
    if (!error.response || [502, 503, 504].includes(error.response.status)) {
      window.dispatchEvent(new Event('sm-backend-down'));
    }

    if (error.response?.status === 401 && !original._retry && !original.url?.includes('/auth/')) {
      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        }).then(token => {
          original.headers.Authorization = `Bearer ${token}`;
          return api(original);
        });
      }

      original._retry = true;
      isRefreshing    = true;

      try {
        const { default: useAuthStore } = await import('../store/authStore');
        const newToken = await useAuthStore.getState().refreshAccessToken();
        processQueue(null, newToken);
        original.headers.Authorization = `Bearer ${newToken}`;
        return api(original);
      } catch (err) {
        processQueue(err, null);
        const { default: useAuthStore } = await import('../store/authStore');
        useAuthStore.getState().logout();
        window.location.href = '/login';
        return Promise.reject(err);
      } finally {
        isRefreshing = false;
      }
    }

    return Promise.reject(error);
  }
);

export default api;
