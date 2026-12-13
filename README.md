# Laboratorio de Moléculas — prototipo digital

Prototipo jugable del juego de mesa **Laboratorio de Moléculas**, pensado para probar la construcción de moléculas, reacciones, investigaciones, objetivos comerciales y contaminación.

## Probar el juego

La versión publicada con GitHub Pages se abre directamente desde el navegador, sin instalación. Esa versión conserva la conexión directa entre navegadores como compatibilidad.

Para partidas con reconexión, usá el servidor Node incluido en este repositorio.

## Modo online

1. Una persona elige **Crear sala privada** y comparte el código `LAB-0000`.
2. La otra abre el mismo enlace, elige **Ingresar con código** y escribe ese código.
3. La mesa, los turnos y las manos individuales se sincronizan a través del servidor.

El servidor mantiene el estado más reciente de cada sala y permite que un jugador recargue la página y vuelva a entrar automáticamente. Las reglas todavía son validadas por el navegador anfitrión: este backend está pensado para probar el juego con amigos, no para partidas competitivas públicas.

## Funciones incluidas

- Tablero molecular dividido en cuatro estructuras de 10 × 10.
- Colocación reversible de átomos y enlaces durante el turno.
- Enlaces horizontales, verticales y diagonales con orientación automática.
- Límite de colocación: un átomo por estructura y una colocación doble por turno.
- Matraces personales y captura de moléculas.
- Editor de reacciones.
- Mazo experimental de 30 investigaciones del reglamento US v3.8.
- Selección inicial privada: cada jugador recibe cuatro investigaciones al azar y conserva dos.
- Entrega de investigaciones desde los matraces, con validación estructural, aprobación y puntuación.
- Ventanas movibles para consultar el tablero durante decisiones y aprobaciones.
- Objetivos comerciales.
- Economía, puntos de victoria y contaminación.

## Levantarlo en tu computadora

Necesitás **Git** y, según cómo lo corras, **Docker** o **Node.js 20 o posterior**.

```bash
git clone https://github.com/Tutukita/Labchem.git
cd Labchem
```

Con Docker, sin instalar Node:

```bash
docker build -t labchem .
docker run --rm -p 127.0.0.1:4175:4175 labchem
```

O con Node:

```bash
npm install
npm start
```

Abrí **http://localhost:4175**. El mismo proceso sirve el juego y acepta las conexiones WebSocket en `/ws`. El estado del servicio se consulta en `/health`. Se apaga con `Ctrl+C`.

- **Jugar de a dos en la misma computadora**: creá la sala en una ventana normal y entrá con el código desde una de incógnito. Dos pestañas de la misma ventana comparten la sesión guardada.
- **Ver tus cambios**: con Node, recargá la página si cambiaste `dist/` y reiniciá `npm start` si cambiaste `server/`. Con Docker, volvé a construir la imagen.
- **El puerto 4175 está ocupado**: con Docker usá `-p 127.0.0.1:4180:4175`; con Node, `PORT=4180 npm start` (en PowerShell, `$env:PORT=4180; npm start`).

Las comprobaciones automáticas (mazo, validación molecular y servidor) necesitan Node y `npm install`:

```bash
npm test
```

## Hospedarlo

Subí el repositorio a un proveedor que ejecute Node.js y admita WebSockets. Configurá:

- Comando de instalación: `npm install`
- Comando de inicio: `npm start`
- Puerto: la variable `PORT` que entregue el proveedor
- Comprobación de salud: `/health`

No hace falta separar frontend y backend: el servidor entrega la carpeta `dist` y usa el mismo dominio para `/ws`. Una vez desplegado, compartí la URL pública con ambos jugadores.

También se incluye `render.yaml` como ejemplo para Render. Si preferís mantener el frontend en GitHub Pages y alojar solamente el backend, definí la URL pública WebSocket en `dist/config.js`, por ejemplo:

```js
window.LABCHEM_SERVER_URL = 'wss://tu-servidor.example/ws';
```

Las salas se guardan en memoria. Sobreviven a una recarga o una desconexión breve de los jugadores, pero se pierden cuando el servidor se reinicia o vuelve a desplegarse. Las salas vacías vencen luego de dos horas.

## Estructura

- `dist/index.html`: estructura de la interfaz.
- `dist/styles.css`: diseño visual y grillas.
- `dist/app.js`: reglas y comportamiento del prototipo.
- `dist/config.js`: URL opcional del backend cuando se hospeda por separado.
- `server/index.js`: servidor HTTP, salas y sincronización WebSocket.
- `package.json`: dependencias y comandos del servidor.
- `render.yaml`: ejemplo de despliegue.
- `.github/workflows/deploy-pages.yml`: publicación automática en GitHub Pages.

## Próximo objetivo

Persistir las partidas en una base de datos y trasladar la validación de reglas al servidor.

## Versiones y despliegue

1. Creá una rama, hacé el cambio y probalo en tu computadora.
2. Si cambiaste el juego, el servidor o el `Dockerfile`, subí el número de `VERSION` (X.Y.Z). CI lo chequea en el pull request, corre las pruebas y construye la imagen.
3. Al mergear en `main`, GitHub Actions publica la imagen `labchem` con ese número en ghcr. Una versión publicada no se pisa: para otro cambio, otra versión.
4. **Dev es automático**: Jenkins detecta la versión nueva y la despliega en unos minutos.
5. **Prod es a mano**: en Jenkins, carpeta `local-dev-stack`, job **`prod-labchem`** → *Build Now*. Muestra qué versión hay en dev y cuál en prod, y espera 15 minutos la confirmación en *Paused for Input*, en el menú de la izquierda. A prod solo llega lo que ya pasó por dev.

Las salas viven en memoria: cada despliegue corta las partidas en curso. Si no ves el job o el despliegue falla, avisale al administrador con el link del build.
