<div align="center">

<img src="icon-192.png" alt="Logotipo de Glutless" width="96" height="96">

# Glutless

**Encuentra los sitios más cercanos y fiables para comer sin gluten.**

[![Publicación](https://github.com/Xelofrost/Glutless/actions/workflows/pages.yml/badge.svg)](https://github.com/Xelofrost/Glutless/actions/workflows/pages.yml)
![PWA](https://img.shields.io/badge/PWA-instalable-1f7a5a)
![JavaScript](https://img.shields.io/badge/JavaScript-sin_dependencias-f2b33d)

[**Abrir la app →**](https://xelofrost.github.io/Glutless/)

</div>

---

Glutless es una aplicación web progresiva (PWA) pensada para personas celíacas. Busca en tiempo real los locales de tu zona en Google Maps y OpenStreetMap, combina las señales de ambas fuentes y los ordena por **fiabilidad para celíacos**, **calidad** y **cercanía**. Se instala en el móvil como una app nativa, sin pasar por ninguna tienda.

## Índice

- [Funcionalidades](#funcionalidades)
- [Cómo funciona](#cómo-funciona)
- [Tecnología](#tecnología)
- [Estructura del proyecto](#estructura-del-proyecto)
- [Puesta en marcha](#puesta-en-marcha)
- [Desarrollo local](#desarrollo-local)
- [Configuración](#configuración)
- [Costes y límites de uso](#costes-y-límites-de-uso)
- [Privacidad](#privacidad)
- [Limitaciones conocidas](#limitaciones-conocidas)

## Funcionalidades

| | |
| --- | --- |
| **Búsqueda cercana** | Por GPS o escribiendo cualquier dirección, con radio de 1 a 25 km. |
| **Arranque instantáneo** | Al abrir, muestra al momento la última zona consultada y la actualiza cuando llega el GPS. |
| **Puntuación de fiabilidad** | De 0 a 100, explicada punto por punto en cada ficha. |
| **Filtros y orden** | Locales especializados, abiertos ahora o solo fiables; orden recomendado, por fiabilidad, calidad o distancia. |
| **Ficha del local** | Mapa, dirección, horario (con el día de hoy resaltado), web, teléfono, fotos y reseñas de Google, ruta a pie y botón para localizarlo en Google Maps. Se cierra con el botón atrás del móvil. |
| **Reseñas sobre gluten** | Acceso directo para ver en Google Maps solo las opiniones que hablan del gluten. |
| **Mapa** | Los 40 mejores resultados con su puntuación. |
| **Favoritos** | Guarda los locales visitados, con fecha, accesibles desde cualquier ciudad. |
| **App instalable** | Icono propio, pantalla completa, accesos directos y arranque sin conexión. |
| **Modo claro y oscuro** | Se adapta automáticamente al sistema. |

## Cómo funciona

```
GPS o dirección ──► ¿zona cubierta por una búsqueda de los últimos 7 días? ──sí──► datos guardados
                                    │ no
                                    ▼
             10 búsquedas en Google Places  +  consulta a OpenStreetMap   (en paralelo)
                                    │
                                    ▼
          fusión de fuentes ─► filtro por radio ─► puntuación ─► lista, mapa y fichas
```

**Fuentes de datos**

- **Google Places API (New)**: diez búsquedas temáticas por zona (restaurantes, panaderías, pastelerías, pizzerías, cafeterías, tapas, menús para celíacos…). Un local que aparece en varias búsquedas distintas gana fiabilidad.
- **OpenStreetMap (Overpass API)**: locales etiquetados por la comunidad con `diet:gluten_free=only|yes|limited`.
- **Places UI Kit**: fotos, valoración y reseñas de Google en la ficha de cada local.

Los resultados de ambas fuentes se emparejan por proximidad (menos de 120 m) y similitud de nombre.

**Puntuación**

| Nota | Cálculo |
| --- | --- |
| **Fiabilidad** | Suma de señales: apariciones en las búsquedas, etiqueta de OpenStreetMap, nombre del local («100% sin gluten» o especializado) y, cuando están disponibles, señales extraídas de las reseñas. |
| **Calidad** | Media bayesiana de la valoración de Google, para no premiar a locales con muy pocas reseñas. |
| **Recomendado** | 60 % fiabilidad + 28 % calidad + 12 % cercanía. |

Los pesos y umbrales se pueden ajustar en la función `scorePlace` de `app.js`.

## Tecnología

- **HTML, CSS y JavaScript sin frameworks ni dependencias**: no hay paso de compilación.
- **Google Maps JavaScript API**: mapas, Places API (New) y Places UI Kit.
- **Overpass API** de OpenStreetMap.
- **PWA**: Web App Manifest y Service Worker con estrategia *network first*.
- **GitHub Pages + GitHub Actions** para el despliegue continuo.

## Estructura del proyecto

```
.
├── index.html               Estructura de la interfaz
├── styles.css               Estilos, con modo claro y oscuro
├── app.js                   Lógica: búsqueda, fusión, puntuación, interfaz y favoritos
├── config.js                Configuración en tiempo de despliegue (clave de API)
├── sw.js                    Service Worker
├── manifest.webmanifest     Manifiesto de la PWA
├── icon*.png, icon.svg      Iconos (normales y maskable)
├── netlify.toml             Configuración alternativa para Netlify
└── .github/workflows/
    └── pages.yml            Despliegue en GitHub Pages
```

## Puesta en marcha

### 1. Clave de Google Maps Platform

1. Crea un proyecto en [Google Cloud Console](https://console.cloud.google.com/) y vincula una cuenta de facturación.
2. Habilita **Maps JavaScript API**, **Places API (New)** y **Places UI Kit**.
3. Crea una clave de API y restríngela:
   - **Restricción de aplicaciones**: sitios web → `https://<usuario>.github.io/*`
   - **Restricción de API**: solo las tres APIs anteriores.
4. Recomendado: crea una alerta de presupuesto y limita las cuotas por minuto de Places API.

### 2. Despliegue en GitHub Pages

1. Haz un fork o sube el código a un repositorio propio.
2. En **Settings → Secrets and variables → Actions**, crea el secreto `GOOGLE_MAPS_API_KEY` con tu clave.
3. En **Settings → Pages → Source**, selecciona **GitHub Actions**.
4. Cada `push` a `main` publica la app automáticamente.

Durante el despliegue, el flujo de trabajo:

- inyecta la clave en `config.js`, de modo que nunca se guarda en el código fuente;
- añade la versión del commit a los recursos (`app.js?v=<sha>`) para evitar versiones antiguas en caché;
- publica únicamente los archivos de la aplicación.

> Si no se define el secreto, la app pedirá la clave al usuario en la primera ejecución y la guardará solo en su dispositivo.

### 3. Instalación en el móvil

- **Android** (Chrome, Edge, Samsung Internet): botón **Instalar** dentro de la propia app.
- **iPhone** (Safari): **Compartir → Añadir a pantalla de inicio**. La app muestra estos pasos.

## Desarrollo local

```bash
git clone https://github.com/Xelofrost/Glutless.git
cd Glutless
python3 -m http.server 8000
```

Abre `http://localhost:8000` y añade `http://localhost:8000/*` a los sitios permitidos de tu clave. En `localhost` la geolocalización y el Service Worker funcionan sin https. Puedes escribir la clave en **Ajustes** o, solo en local, en `config.js`. No la subas al repositorio.

## Configuración

Constantes principales al inicio de `app.js`:

| Constante | Valor | Descripción |
| --- | --- | --- |
| `QUERIES` | 10 búsquedas | Términos que se envían a Google en cada zona. |
| `MONTHLY_LIMIT` | `900` | Tope mensual de consultas de búsqueda por dispositivo. |
| `CACHE_MS` | 7 días | Tiempo durante el que se reutiliza una zona ya consultada. |
| `MAX_ZONES` | `8` | Zonas guardadas como máximo en el dispositivo. |
| `QUOTA_WARN` | `0.8` | A partir de qué parte del tope se avisa al usuario. |
| `FIELDS` | — | Campos solicitados a Places API; determinan el coste de cada consulta. |

## Costes y límites de uso

Cada zona nueva consume 10 consultas de Text Search. Google ofrece un uso gratuito mensual por tipo de consulta (consulta la [tabla de precios](https://developers.google.com/maps/billing-and-pricing/pricing) vigente). Para no superarlo, la aplicación:

- **reutiliza zonas durante 7 días**: una búsqueda guardada sirve para cualquier posición cuyo radio quepa en el de la búsqueda original (con un margen del 25 %), así que reabrir la app, moverse unos cientos de metros o reducir el radio no genera consultas;
- solo vuelve a consultar una zona guardada si el usuario pulsa **Actualizar**, previa confirmación;
- guarda las direcciones ya buscadas para no volver a geocodificarlas;
- reutiliza un único mapa para todas las fichas;
- no solicita los campos `reviews` ni `photos`, que encarecen cada consulta;
- **avisa al llegar al 80 % del tope** con las búsquedas de zona que quedan;
- detiene las consultas a Google al llegar a `MONTHLY_LIMIT` y usa solo zonas guardadas y OpenStreetMap hasta el día 1;
- muestra el consumo del mes y las zonas guardadas en **Ajustes**.

El contador es local a cada dispositivo. Si varias personas usan la misma clave, configura además una alerta de presupuesto en Google Cloud.

## Privacidad

- La ubicación solo se usa para buscar locales en Google Maps y OpenStreetMap; no se envía a ningún otro servicio.
- La app pide el permiso de ubicación con una explicación previa y permite buscar escribiendo una dirección.
- Favoritos, preferencias y caché se guardan únicamente en el `localStorage` del dispositivo.
- No hay servidor propio, cuentas de usuario ni analítica.

## Limitaciones conocidas

- **Proyectos con facturación en el Espacio Económico Europeo**: Places API no devuelve el texto de las reseñas ni las fotos, y sus [condiciones específicas](https://developers.google.com/maps/comms/eea/places) restringen mostrar contenido de Places junto a un mapa. Las reseñas y fotos se muestran mediante Places UI Kit y la puntuación se calcula sin analizar reseñas. El analizador de reseñas sigue en el código para proyectos de otras regiones.
- Places UI Kit no permite filtrar reseñas por contenido. La ficha enlaza a Google Maps, donde sí se pueden buscar dentro de las reseñas.
- Si Google no responde, la app muestra solo los locales de OpenStreetMap y no descuenta esas consultas del tope.
- Los favoritos no se sincronizan entre dispositivos.
- La puntuación es orientativa: confirma siempre con el local que puede atender tus necesidades.
