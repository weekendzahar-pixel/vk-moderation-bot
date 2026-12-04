# --- Этап 1: Установка зависимостей и сборка ---
FROM node:20-alpine AS builder

WORKDIR /app

# Копируем только файлы зависимостей, чтобы кэшировать слой
COPY package.json package-lock.json* ./
# Используем npm install, если package-lock.json нет
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

# Копируем все остальные файлы
COPY . .

# Собираем Next.js проект
RUN npx next build

# --- Этап 2: Запуск ---
FROM node:20-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

# Копируем необходимые файлы из этапа сборки
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/public ./public

EXPOSE 3000

# Запускаем Next.js
CMD ["npx", "next", "start"]
