// La clave de Google Maps NO se guarda en el repositorio.
// Al publicar, GitHub Actions rellena este archivo con el secreto GOOGLE_MAPS_API_KEY
// (Settings → Secrets and variables → Actions). Si no hay secreto, la app pide la clave en el móvil.
window.SGC_CONFIG = {
  googleMapsApiKey: '',
  mapId: '' // opcional; si está vacío se usa DEMO_MAP_ID
};
