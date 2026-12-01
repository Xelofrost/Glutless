# Glutless

Aplicación para encontrar sitios que sean buenos para celíacos: los más cercanos, ordenados por fiabilidad y calidad.

App móvil (PWA: se instala desde el navegador como una app) que muestra los sitios más cercanos donde puede comer una persona celíaca, ordenados por **fiabilidad** y **calidad**.

## Qué hace

- Detecta tu ubicación (o buscas otra zona) y busca en un radio de 1 a 25 km.
- **Google Maps (Places API New)**: lanza 10 búsquedas distintas por zona (restaurantes, panaderías, pastelerías, pizzerías, hamburgueserías, cafeterías, tapas, menús para celíacos y en inglés) y lee las reseñas de cada sitio.
- **OpenStreetMap (Overpass)**: cruza con los locales etiquetados `diet:gluten_free=only/yes/limited` (información comunitaria e independiente de Google).
- Analiza las reseñas buscando señales para celíacos:
  - A favor: 100% sin gluten, cocina separada, freidora aparte, protocolo, personal informado, sin reacciones, carta sin gluten, certificado FACE / Espiga Barrada…
  - En contra: contaminación cruzada, reacciones tras comer, pocas opciones, "no garantizan", personal desinformado.
- Calcula:
  - **Fiabilidad celíaca (0-100)**: señales de búsquedas + OSM + nombre del local + reseñas.
  - **Calidad (0-100)**: nota de Google corregida por número de reseñas (media bayesiana).
  - **Recomendado** = 60 % fiabilidad + 28 % calidad + 12 % cercanía.
- Lista y mapa, filtros (100% sin gluten, abierto ahora, solo fiables), orden (recomendado, fiabilidad, calidad, distancia).
- Ficha de cada sitio: foto, puntuaciones explicadas, mapa con su ubicación y la tuya, horario, reseñas que hablan del gluten (resaltadas), resto de opiniones y botones **Localizar en Google Maps**, Cómo llegar, Web y Teléfono.
- **Favoritos**: corazón en cada local (lista y ficha) para guardar los sitios que has visitado. Pestaña *Favoritos* con la fecha en que los guardaste; se ven aunque estés en otra ciudad. Se guardan en el propio móvil.
- **Instalable**: botón *Instalar* dentro de la app (Android: instalación con un toque; iPhone: guía paso a paso), icono adaptativo, accesos directos al mantener pulsado el icono (*Mis favoritos*, *Cerca de mí*) y arranque instantáneo sin conexión de la interfaz.
- Caché de 12 h por zona y tope de 900 consultas a Google al mes por móvil (Google da 1.000 gratis): al llegar, solo muestra OpenStreetMap hasta el día 1. El contador está en Ajustes.

## Puesta en marcha (15 min)

### 1. Clave de Google Maps
1. Entra en https://console.cloud.google.com/ y crea un proyecto.
2. Activa la facturación (Google da un uso gratuito mensual; revisa los precios vigentes de Places API).
3. En *APIs y servicios → Biblioteca* activa **Maps JavaScript API**, **Places API (New)** y **Places UI Kit** (este último muestra fotos y reseñas: con facturación en Europa, Places API ya no las devuelve).
4. En *Credenciales* crea una clave de API y **restríngela**:
   - Restricción de aplicación: *Sitios web* → añade tu dominio (p. ej. `https://tuusuario.github.io/*`).
   - Restricción de API: solo Maps JavaScript API, Places API (New) y Places UI Kit.
5. Recomendado: pon un límite de cuota diaria en Places API para no llevarte sustos.

### 2. Pon tu clave en `config.js` (recomendado)
Así nadie tiene que escribirla al instalar la app:
```js
window.SGC_CONFIG = { googleMapsApiKey: 'AIza...tu clave...', mapId: '' };
```
Como la clave va en una web pública, la restricción por dominio del paso 1 es imprescindible.

### 3. Publicarla (necesita HTTPS para la ubicación y para instalarse)
**Netlify Drop (2 minutos, sin cuenta técnica):** entra en https://app.netlify.com/drop y arrastra la carpeta `glutless`. Te da una dirección https; el `netlify.toml` incluido ya configura las cabeceras.

**GitHub Pages (se actualiza sola):** sube la carpeta a un repositorio → *Settings → Pages → Source: GitHub Actions*. El flujo `.github/workflows/pages.yml` incluido la publica en cada cambio.

Después vuelve a Google Cloud y añade esa dirección (p. ej. `https://tu-app.netlify.app/*`) en la restricción de la clave.

Para probar en el ordenador: `python3 -m http.server 8000` y abre http://localhost:8000 (localhost cuenta como seguro).

### 4. Instalar en el móvil
Abre la dirección en el móvil y pulsa **Instalar** en el aviso verde de la app:
- **Android (Chrome, Edge, Samsung Internet):** aparece el diálogo de instalación del sistema; un toque y queda en el cajón de apps.
- **iPhone (Safari):** la app muestra los pasos: *Compartir → Añadir a pantalla de inicio → Añadir*. En iPhone solo Safari permite instalar.

Una vez instalada se abre a pantalla completa, con su icono, y mantiene los favoritos.

### ¿Y en la Play Store?
Con la app ya publicada, entra en https://www.pwabuilder.com, pega la dirección y genera el paquete Android (TWA) para subirlo a Google Play. Para la App Store hace falta empaquetarla con Xcode (PWABuilder también genera el proyecto).

## Archivos

| Archivo | Qué es |
|---|---|
| `index.html` | Estructura de la app |
| `styles.css` | Diseño (claro y oscuro automáticos) |
| `app.js` | Búsquedas, análisis de reseñas, puntuación, mapa y fichas |
| `config.js` | Clave de API opcional |
| `manifest.webmanifest`, `sw.js`, `icon*`, `apple-touch-icon.png` | Lo necesario para instalarla como app |
| `netlify.toml`, `.github/workflows/pages.yml`, `.nojekyll` | Publicación en Netlify o GitHub Pages |

## Ajustar el algoritmo
En `app.js`:
- `QUERIES`: las búsquedas que se lanzan a Google.
- `POS` / `NEG`: expresiones que suben o bajan la fiabilidad.
- `scorePlace()`: los pesos de cada fuente y la fórmula final.

## Límites a tener en cuenta
- Con facturación en el Espacio Económico Europeo, Places API no devuelve reseñas ni fotos: la fiabilidad se calcula con las búsquedas, el nombre y OpenStreetMap, y las opiniones se muestran con Places UI Kit en la ficha.
- Las reseñas con fotos o en otros idiomas también se analizan, pero el análisis es por palabras clave: es orientativo.
- Find Me Gluten Free y el listado de FACE no tienen API pública; la ficha incluye un enlace para buscar más opiniones de celíacos en internet.
- Los favoritos se guardan en el navegador del móvil: si borras los datos del navegador o desinstalas la app, se pierden, y no se sincronizan entre dispositivos.
- La puntuación es una ayuda, no una garantía: confirma siempre con el local.
