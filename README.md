# iCOOL · مراقبة أنظمة Deye

منصة مربوطة بـ Deye Cloud OpenAPI (سيرفر Europe، شركة Icool) لمراقبة كل أنظمة iCOOL.

## الميزات
- قائمة الأنظمة + فلتر متصل/غير متصل
- الذروة اليومية (حتى سنتين) + ملخص شهري + CSV
- منحنى اليوم (كل 5 دقائق)، القيم اللحظية، الأجهزة
- **تقييم الأداء**: قدرة الألواح مقارنة بالمتوقع (مع استبعاد أوقات امتلاء البطارية)، الإنتاج kWh/kWp، مقارنة الـ Strings (تيار/جهد)، Clipping، حرارة الإنفرتر، البطارية
- **ترتيب أداء كل الأنظمة**
- **التنبيهات** كل 30 دقيقة (أعطال Deye، فصل، اتصال جزئي) + تلغرام
- **تقرير شهري للزبون** قابل للطباعة PDF
- قاعدة بيانات Supabase (`icool-deye-monitor`) فيها الإحصاءات اليومية لكل الأنظمة

## متغيرات Vercel
DEYE_APP_ID, DEYE_APP_SECRET, DEYE_EMAIL, DEYE_PASSWORD, DEYE_COMPANY_ID, DEYE_BASE_URL,
ACCESS_CODE, STATION_TZ, SUPABASE_URL, SUPABASE_KEY, DB_SECRET, CRON_SECRET, TELEGRAM_TOKEN (اختياري)
GREE_USER, GREE_PASS (حساب Gree+ الخاص بـ iCOOL)، GREE_REGION (اختياري: "Middle East" أو "Europe"… وإلا تُكتشف تلقائياً)

## مكيفات Gree (سحابة Gree+)
بدون أي جهاز عند الزبون: المنصة تدخل سحابة Gree+ بحساب iCOOL وتتحكم بالمكيفات عبر خادم MQTT الخاص بـ Gree
(أو بوابة TLS للموديلات القديمة قبل V3.2). الزبون يشارك مكيفاته مع حساب iCOOL من تطبيق Gree+.
في المنصة: الإعدادات ← الأحمال الذكية ← «+ مكيف Gree». المكيف يُفصل/يُشغّل تلقائياً مثل أحمال eWeLink،
وزر 🌡 يقرأ حالته (وضع، ضبط، حرارة الغرفة) ويضبط الوضع والحرارة. الواجهة: `/api/gree?op=status|login|devices|state&mac=`، و POST `{mac,on,mode,setC,fan}`.
البروتوكول غير رسمي (مفكوك من مشروع homeassistant-gree-cloud)، لذلك قد يتأثر إذا غيّرت Gree سحابتها.

## البنية
كل الـ API عبر دالة واحدة `api/main.js` (حد Hobby = 12 دالة) والمنطق في `lib/`.

## المهام المجدولة
- Vercel Cron: `/api/cron/sync` يومياً
- Supabase pg_cron: `/api/cron/alerts` كل 30 دقيقة، `/api/cron/backfill` لملء التاريخ
