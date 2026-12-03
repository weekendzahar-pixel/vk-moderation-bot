FROM node:22-slim AS base
WORKDIR /app

# Зависимости
COPY package.json package-lock.json* ./
RUN npm ci --ignore-scripts

# Исходники и сборка
COPY . /app
RUN ls -la /app && npx next build
# Запуск
ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000
CMD ["npx", "next", "start", "--hostname", "0.0.0.0", "--port", "3000"]
