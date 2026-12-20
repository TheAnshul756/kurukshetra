# Portable production image. Railway and Fly.io auto-detect this Dockerfile.
# --omit=dev installs only express + ws (not the Playwright screenshot tooling).
FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

ENV NODE_ENV=production
# Platforms inject PORT; the server reads process.env.PORT and falls back to 3000.
EXPOSE 3000

CMD ["npm", "start"]
