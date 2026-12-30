# egypt-payments

واجهة واحدة في Node لكل بوابات الدفع المصرية. تكتب الدفع مرة واحدة، وتغيّر البوابة من الكونفيج.

- **Paymob (بايموب)** — كروت، محافظ، تقسيط، كاش، وصفحة دفع مستضافة (Unified Checkout)
- **Kashier (كاشير)** — كروت، محافظ، **إنستاپاي**، تقسيط، وجلسات دفع مستضافة
- **Fawry (فوري)** — أرقام مرجعية، كروت، محافظ، ValU
- **Geidea (جيديا)** — كروت، محافظ، تقسيط، وصفحة دفع مدمجة
- **Stripe** — لمن كيانه القانوني **خارج مصر** فقط
- **Fake** — درايفر وهمي لا يخرج من السيرفر، للاختبارات والتطوير المحلي

يحتاج Node 18 فأحدث، ومن غير أي مكتبة خارجية: الاتصال بالبوابات شغّال بـ`fetch` اللي جوه Node، والتوقيعات بـ`node:crypto`. بيتنزل ESM وCommonJS ومعاه تعريفات TypeScript كاملة.

دي النسخة Node/TypeScript من [`0x15b3f/laravel-egypt-payments`](https://github.com/0x15b3f/laravel-egypt-payments): نفس الست درايفرز، نفس العمليات الستة، نفس تقرير الـcapabilities، نفس أسماء متغيرات البيئة، نفس طرق التوقيع، والفلوس بالقرش جوه وبالجنيه عند الحدود.

---

## التنصيب

```bash
npm install egypt-payments
```

## العمليات

| العملية | وظيفتها |
| --- | --- |
| `createPayment()` | صفحة دفع مستضافة. ترجّع `PaymentResult` فيه `redirectUrl` (أو في جيديا: رقم جلسة للصفحة المدمجة). |
| `createPaymentRequest()` | طلب دفع/لينك تبعته للعميل: لينك intention، جلسة كاشير، رقم فوري المرجعي. |
| `refund()` | استرداد كامل أو جزئي لعملية مدفوعة. |
| `void()` | إلغاء عملية متحجزة قبل ما تتخصم فعليًا. باي موب وكاشير بس، والباقي بيرمي `UnsupportedOperationError`. |
| `fetch()` | سؤال البوابة عن حالة عملية دفع. |
| `parseWebhook()` | التحقق من التوقيع وتحويل بيانات البوابة إلى `WebhookEvent`. متزامنة لأنها حسابات بس. |

كل عملية بتكلم البوابة بترجع Promise، و`parseWebhook()` و`capabilities()` متزامنين.

## البداية السريعة

```ts
import { Customer, EgyptPayments, PaymentRequest } from "egypt-payments";

const client = new EgyptPayments();          // بيقرأ متغيرات البيئة، وتقدر تمرر config

const payment = await client.gateway("paymob").createPayment(
  PaymentRequest.fromAmount(
    250.5,                                   // بالجنيه، وبيتحول لقرش جوه
    "ORD-1001",
    {
      description: "اشتراك دليل تيرا",
      customer: Customer.make("إسماعيل محمد", "ismail@example.com", "01012345678"),
      returnUrl: "https://example.com/checkout/return",
      webhookUrl: "https://example.com/egypt-payments/webhook/paymob",
    },
  ),
);

console.log(payment.redirectUrl);            // وجّه العميل هنا
```

لو عندك القرش جاهز، ابني الطلب على طول: `new PaymentRequest({ amountMinor: 25050, orderReference: "ORD-1001" })`. أي مبلغ صفر أو سالب بيرمي `PaymentError` وقت الإنشاء، مش وقت ما تكلم البوابة.

الاسترداد والاستعلام:

```ts
import { RefundRequest } from "egypt-payments";

const refund = await client.gateway("paymob").refund(RefundRequest.partial(transactionId, 5000)); // ٥٠ جنيه
const payment = await client.gateway("paymob").fetch(transactionId);
console.log(payment.status.value);
```

إلغاء عملية متحجزة ولسه ما اتخصمتش:

```ts
import { VoidRequest } from "egypt-payments";

const voided = await client.gateway("paymob").void(VoidRequest.for(transactionId));
console.log(voided.status.value);   // "canceled"
```

كاشير بتتعامل مع الأوردر مش العملية، فابعت رقم الأوردر لو معاك:

```ts
await client.gateway("kashier").void(new VoidRequest({ transactionId, orderReference: "ORD-1001" }));
```

الـvoid مش استرداد: هو بيلغي فلوس متحجزة ولسه ما اتسحبتش. لو العملية اتخصمت، اعمل `refund()` بدل منها. وراجع `capabilities().void` قبل ما تعرضها في الواجهة: بترجع `false` لفوري وجيديا وStripe والدرايفر الوهمي.

## الأنواع (Types)

أسماء الخصائص camelCase زي ما Node بيتوقع، و`toJSON()` بيطلع نفس مفاتيح snake_case اللي في نسختي PHP وبايثون، فالسطر اللي في الداتابيز أو اللوج معناه واحد في كل النسخ.

```ts
const payment = await client.gateway("fake").createPayment(
  PaymentRequest.fromAmount(250.5, "ORD-1001"),
);

payment.amountMinor;      // 25050
payment.toJSON();         // { amount_minor: 25050, order_reference: "ORD-1001", ... }
JSON.stringify(payment);  // نفس مفاتيح snake_case
```

## الـWebhooks

```ts
import { EgyptPayments, InvalidSignatureError } from "egypt-payments";

const client = new EgyptPayments();

try {
  const event = client.parseWebhook(
    "paymob",                 // اسم البوابة من الرابط
    payload,                  // جسم الطلب بعد تحويله JSON
    headers,                  // الهيدرز، والحروف الكبيرة والصغيرة مش بتفرق
    query,                    // باراميترات الرابط
    rawBody,                  // البايتات زي ما وصلت
  );
} catch (error) {
  if (error instanceof InvalidSignatureError) return 401;
  throw error;
}
```

أو استخدم `handleWebhook` وهيترجع كود الحالة والتوجيه:

```ts
const { status, body } = await handleWebhook(
  client, "paymob", payload, headers, query, rawBody,
  { onSuccess: (event) => markPaid(event.orderReference) },
);
// 200 {"status": "ok"} | 401 {"status": "invalid_signature"} | 422 {"status": "unsupported"}
```

ومع Express سطر واحد:

```ts
app.use(express.json({ verify: (req, _res, buffer) => { req.rawBody = buffer; } }));
app.post("/egypt-payments/webhook/:gateway", expressWebhookHandler(client));
```

قواعد مهمة:

- الرجوع من صفحة الدفع **مش** دليل على الدفع. الدليل هو الـwebhook الموقّع أو `fetch()`.
- خزّن رقم العملية عند البوابة واتجاهل التكرار.
- ردّ `200` بسرعة، والشغل التقيل في queue.
- راجع `event.verified`. أحداث جيديا بترجع `verified: false` لأن جيديا مش ناشرة توقيع للـcallback.

## الإعدادات

نفس أسماء متغيرات البيئة اللي في نسختي لارافيل وبايثون، فيكفي `.env` واحد للكل:

```env
EGYPT_PAYMENTS_GATEWAY=paymob
EGYPT_PAYMENTS_CURRENCY=EGP

PAYMOB_SECRET_KEY=
PAYMOB_PUBLIC_KEY=
PAYMOB_API_KEY=
PAYMOB_HMAC_SECRET=
PAYMOB_INTEGRATION_ID_CARD=

KASHIER_MERCHANT_ID=
KASHIER_API_KEY=
KASHIER_SECRET_KEY=
KASHIER_SANDBOX=true

FAWRY_MERCHANT_CODE=
FAWRY_SECURE_KEY=
FAWRY_SANDBOX=true

GEIDEA_PUBLIC_KEY=
GEIDEA_API_PASSWORD=
GEIDEA_REGION=egypt

STRIPE_SECRET=
STRIPE_WEBHOOK_SECRET=
```

الكونفيج اللي بتكتبه بيكسب على البيئة، وتقدر تخلط الاتنين. مفاتيح الكونفيج snake_case زي باقي النسخ، فالكائن الواحد شغّال في كل اللغات:

```ts
const client = new EgyptPayments({
  default: "kashier",
  gateways: {
    kashier: { merchant_id: "MID-123-123", api_key: "...", secret_key: "...", sandbox: false },
  },
});
```

والشكل المختصر كمان شغّال:

```ts
const client = createEgyptPayments({ paymob: { secret_key: "sk_live_..." } });
```

وتقدر تضيف درايفر بتاعك بـ`client.register(...)`.

## الفلوس وأرقام الموبايل

كل حاجة جوه الباكدج **عدد صحيح من القرش**؛ إنت بتبعت بالجنيه وهو بيحوّل.

```ts
import { Amount, EgyptianPhone } from "egypt-payments";

Amount.toMinor(250.5);                     // 25050
Amount.format(25050);                      // "250.50"
EgyptianPhone.normalize("01012345678");    // "+201012345678"
EgyptianPhone.isValid("01012345678");      // true
```

التحويل بيمشي على الكتابة العشرية للمبلغ وحساب صحيح، فبيقرّب نص لفوق زي `round()` في PHP و`ROUND_HALF_UP` في بايثون: `Amount.toMinor(0.125) === 13`.

## الاختبار من غير مفاتيح

```env
EGYPT_PAYMENTS_GATEWAY=fake
```

الدرايفر الوهمي بيعمل مدفوعات واستردادات وأحداث ثابتة من غير أي اتصال بالشبكة، وتقدر توقّع webhook في اختباراتك بـ`Signatures.hmacSha256Hex(raw, "fake-secret")`.

## ملاحظات خاصة بـNode

- **Promises مش callbacks.** كل استدعاء للبوابة بيرجع Promise، و`parseWebhook()` و`capabilities()` متزامنين لأنهم مش بيكلموا الشبكة.
- **تايم أوت واحد.** `fetch` عنده تايم أوت واحد، فـ`EGYPT_PAYMENTS_TIMEOUT` هو اللي بيتطبق، و`EGYPT_PAYMENTS_CONNECT_TIMEOUT` موجود للتوافق بس.
- **بناء مزدوج.** `import` بياخد `dist/esm`، و`require` بياخد `dist/cjs`، والاتنين بنفس تعريفات الأنواع.
- **`PaymentRequest.for()`** في PHP اسمها هنا `fromAmount()` لأن `for` كلمة محجوزة. نفس المعاملات ونفس النتيجة.
- **Transport بتاعك.** مرّر `{ transport }` للعميل لو عايز proxy أو connection pool أو transport بيسجل الطلبات في الاختبارات.

## الثغرات المعروفة

- **فوري** مكتوب من الـSDK الرسمي وعمره ما اشتغل على حساب حقيقي.
- **جيديا** مفيهاش استرداد ولا استعلام حالة، والـcallbacks مش بتتحقق.
- **Void** شغال في باي موب (`POST /api/acceptance/void_refund/void`) وكاشير (`PUT /v3/orders/{orderId}` بـ`apiOperation: VOID`) ومعلن للاتنين. كاشير بتسمح بالإلغاء في نفس اليوم بس؛ بعد كده استخدم الاسترداد.
- **أمان** مش متنفذة في أي نسخة من العيلة دي.
- **Stripe** للكيانات خارج مصر بس.

## الترخيص

MIT. شوف [LICENSE](LICENSE).
