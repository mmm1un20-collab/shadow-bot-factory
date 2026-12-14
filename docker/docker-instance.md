# تشغيل النسخ المستضافة في حاويات Docker

عند `HOSTING_MODE=docker` (أو `auto` مع Docker متاح) تُشغَّل كل نسخة في حاوية مستقلة
من **صورة تشغيل** تحتوي كود التشغيل فقط، ويُركّب **مجلد بيانات النسخة فقط**.

## صورة التشغيل
`docker/Dockerfile.runtime` تبني الصورة `shadow-bot-factory-runtime:latest`:

- تنسخ `package.json`, `index.js`, `config.js`, `core/`, `utils/`, `database/`, `services/`, `templates/`.
- **لا تنسخ** `.env` ولا `data/` ولا `node_modules` المحلي (`.dockerignore` يستثنيها).
- تعمل بمستخدم غير جذري (`shadow`, uid 10001).

يُبنيها المشغّل تلقائياً أول مرة عند تشغيل أول نسخة (أو يدوياً):

```bash
docker build -f docker/Dockerfile.runtime -t shadow-bot-factory-runtime:latest .
```

## ما يُشغَّل فعلياً

```
docker run -d --name shadow-instance-<id> \
  --memory <memory_limit_mb>m --memory-swap <memory_limit_mb>m \
  --cpus <cpu_limit> --pids-limit 128 \
  --network none|bridge \
  --env-file <instance>/.container.env \
  -v <instance_data_dir>:/data -w /data \
  --label shadow.instance=<id> \
  shadow-bot-factory-runtime:latest node /app/core/instanceRunner.js
```

- **لا يوجد `-v <project_root>:/app`**: الحاوية لا ترى مجلد المشروع، ولا `.env`، ولا قاعدة بيانات المنصة،
  ولا بوتات أخرى.
- ملف المتغيرات مؤقت بصلاحيات 0600 ويُحذف بعد بدء الحاوية، ويحتوي متغيرات النسخة فقط
  (لا مفتاح تشفير المنصة، ولا مسار قاعدة المنصة).
- `--network none` عند تعطيل الشبكة للنسخة، وإلا `bridge`.
- إيقاف: `docker stop` ثم `docker rm -f`؛ الحالة تُقرأ من `docker inspect`.

## ملاحظة
هذا المشغّل يتطلب Docker على الخادم ولم يُختبر في بيئة التطوير الحالية (لا Docker فيها).
عند عدم توفره يعمل مشغّل العمليات (`HOSTING_MODE=process`)، وهو معزول بالعملية والمجلد والبيئة
مع مراقبة الموارد، لكنه ليس حداً أمنياً ضد كود خبيث — أوقف "الكود المرفوع" من إعدادات المنصة إن لم تثق بالمصادر.
