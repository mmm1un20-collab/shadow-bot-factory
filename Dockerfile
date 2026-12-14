# SHADOW BOT FACTORY - صورة التشغيل
FROM node:22-slim

WORKDIR /app

# تثبيت الحزم الإنتاجية فقط (بدون better-sqlite3 لأن Node 22 يتضمن node:sqlite)
COPY package.json ./
RUN npm install --omit=dev --omit=optional --no-audit --no-fund

COPY . .

ENV NODE_ENV=production
ENV HOSTING_MODE=process

# قاعدة البيانات والبيانات داخل volume
VOLUME ["/app/data"]

CMD ["node", "index.js"]
