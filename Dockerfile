# Labchem: un solo proceso de Node sirve el juego (dist/) y las salas (/ws). Las salas viven en memoria.
#   docker build -t labchem . && docker run --rm -p 127.0.0.1:4175:4175 labchem
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server/ server/
COPY dist/ dist/
USER node
EXPOSE 4175
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO /dev/null http://127.0.0.1:4175/health || exit 1
CMD ["node", "server/index.js"]
