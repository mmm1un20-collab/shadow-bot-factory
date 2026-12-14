'use strict';
/**
 * utils/errors.js - أخطاء موحدة برسائل عربية جاهزة للعرض.
 */

class AppError extends Error {
  constructor(code, userMessage, details = null) {
    super(userMessage);
    this.name = 'AppError';
    this.code = code;
    this.userMessage = userMessage;
    this.details = details;
  }
}

const ERRORS = {
  NOT_FOUND: 'العنصر المطلوب غير موجود.',
  FORBIDDEN: 'لا تملك صلاحية تنفيذ هذا الإجراء.',
  ADMIN_ONLY: 'هذا الإجراء متاح للأدمن فقط.',
  BANNED: 'حسابك محظور من استخدام المنصة.',
  QUOTA: 'وصلت للحد الأقصى المسموح من البوتات. احذف بوتاً أو تواصل مع الأدمن.',
  INVALID_TOKEN: 'التوكن غير صالح. تأكد من نسخه كاملاً من @BotFather.',
  TOKEN_IN_USE: 'هذا البوت مربوط بحساب آخر في المنصة بالفعل.',
  TOKEN_REVOKED: 'التوكن صالح لكن Telegram رفضه. أعد توليد توكن جديد من @BotFather.',
  TELEGRAM_UNAVAILABLE: 'تعذر الاتصال بـ Telegram الآن. حاول بعد قليل.',
  HOSTING_UNAVAILABLE: 'خدمة الاستضافة غير متاحة حالياً على هذا الخادم. تواصل مع الأدمن.',
  DISABLED: 'إنشاء البوتات متوقف مؤقتاً من الأدمن.',
  RATE_LIMITED: 'عدد المحاولات كبير. انتظر قليلاً ثم حاول مرة أخرى.',
  ALREADY_RUNNING: 'البوت يعمل بالفعل.',
  NOT_RUNNING: 'البوت متوقف بالفعل.',
  VALIDATION: 'البيانات المدخلة غير صحيحة.',
  INTERNAL: 'حدث خطأ داخلي. تم تسجيله وسيتم مراجعته.',
  LIMIT: 'وصلت للحد المسموح.',
  TIMEOUT: 'انتهت مهلة العملية. حاول مرة أخرى.',
};

function appError(code, customMessage) {
  return new AppError(code, customMessage || ERRORS[code] || ERRORS.INTERNAL);
}

module.exports = { AppError, ERRORS, appError };

/** خطأ ملكية: يُرمى عند محاولة وصول من غير المالك */
class OwnershipError extends AppError {
  constructor(message = 'هذا العنصر لا يملك للمستخدم الحالي.') {
    super('FORBIDDEN', message);
    this.name = 'OwnershipError';
  }
}

module.exports.OwnershipError = OwnershipError;
