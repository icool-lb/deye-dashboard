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
OWNER_STATION (نظام AMN Solar = 61121121): له حساب Gree+ من GREE_USER / GREE_PASS / GREE_REGION وربط eWeLink القديم

## Smart Life (Tuya)
مشروع واحد لـ iCOOL على iot.tuya.com (Smart Home PaaS، مركز البيانات Central Europe عادةً) ومتغيرات:
TUYA_ACCESS_ID, TUYA_ACCESS_SECRET, TUYA_REGION (eu افتراضياً). حساب Smart Life لكل زبون يُربط بالمشروع
(Devices ← Link Tuya App Account ← Add App Account ← يمسح الزبون الـ QR من التطبيق)، ثم في صفحة النظام:
«اختيار حساب Smart Life لهذا النظام». المنصة لا ترى إلا أجهزة الحساب المربوط بالنظام. الواجهة `/api/tuya?id=&op=status|accounts|devices`.

## مكيفات Gree (سحابة Gree+)
بدون أي جهاز عند الزبون. لكل نظام حساباته: حساب Gree+ الخاص بالزبون (يُدخل من صفحة النظام، كلمة السر مشفّرة
في Supabase) وربط eWeLink خاص به (OAuth). المنصة تتحكم بالمكيفات عبر خادم MQTT الخاص بـ Gree، أو عبر بوابة
Gree (TCP/TLS حسب السحابة) للموديولات القديمة قبل V3.2.
في المنصة: افتح النظام ← ⚙️ الإعدادات ← الأحمال الذكية ← «+ مكيف Gree». المكيف يُفصل/يُشغّل تلقائياً مثل أحمال eWeLink،
وزر 🌡 يقرأ حالته (وضع، ضبط، حرارة الغرفة) ويضبط الوضع والحرارة. الواجهة: `/api/gree?id=<نظام>&op=status|devices|state|probe&mac=`، و POST `{id,op:"link",user,pass}` أو `{id,mac,on,mode,setC,fan}`.
البروتوكول غير رسمي (مفكوك من مشروع homeassistant-gree-cloud)، لذلك قد يتأثر إذا غيّرت Gree سحابتها.

## البنية
كل الـ API عبر دالة واحدة `api/main.js` (حد Hobby = 12 دالة) والمنطق في `lib/`.

## المهام المجدولة
- Vercel Cron: `/api/cron/sync` يومياً
- Supabase pg_cron: `/api/cron/alerts` كل 30 دقيقة، `/api/cron/backfill` لملء التاريخ
