/**
 * ضوابط ومولّد كلمات المرور القوية (8 مراتب على الأقل، تتضمن حرفاً ورمزاً خاصاً على الأقل)
 */

const LETTER_REGEX = /[A-Za-z\u0600-\u06FF]/;
const SYMBOL_REGEX = /[^A-Za-z0-9\u0600-\u06FF\s]/;

export interface PasswordValidationResult {
    valid: boolean;
    reason?: string;
}

export function validateStrongPassword(password: string): PasswordValidationResult {
    if (!password || password.length < 8) {
        return {
            valid: false,
            reason: 'كلمة المرور يجب أن تتكون من 8 مراتب (أحرف/أرقام) على الأقل.',
        };
    }
    if (!LETTER_REGEX.test(password)) {
        return {
            valid: false,
            reason: 'كلمة المرور يجب أن تحتوي على حرف واحد على الأقل.',
        };
    }
    if (!SYMBOL_REGEX.test(password)) {
        return {
            valid: false,
            reason: 'كلمة المرور يجب أن تحتوي على رمز خاص واحد على الأقل (مثل @ أو # أو !).',
        };
    }
    return { valid: true };
}

/**
 * يولّد كلمة مرور عشوائية مؤقتة بطول 10 خانات تطابق الضوابط الأمنية المعتمدة.
 */
export function generateStrongTempPassword(): string {
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const lower = 'abcdefghjkmnpqrstuvwxyz';
    const digits = '23456789';
    const symbols = '@#!$%&';
    const all = upper + lower + digits + symbols;

    const getRandomChar = (charset: string): string => {
        if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
            const arr = new Uint32Array(1);
            crypto.getRandomValues(arr);
            return charset[arr[0] % charset.length];
        }
        return charset[Math.floor(Math.random() * charset.length)];
    };

    const chars = [
        getRandomChar(upper),
        getRandomChar(lower),
        getRandomChar(digits),
        getRandomChar(symbols),
        getRandomChar(lower),
        getRandomChar(digits),
        getRandomChar(upper),
        getRandomChar(digits),
        getRandomChar(lower),
        getRandomChar(symbols),
    ];

    for (let i = chars.length - 1; i > 0; i--) {
        const idx = typeof crypto !== 'undefined' && crypto.getRandomValues
            ? crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1)
            : Math.floor(Math.random() * (i + 1));
        [chars[i], chars[idx]] = [chars[idx], chars[i]];
    }

    // ضمان عدم البدء أو الانتهاء بمسافة وضمان وجود كل المتطلبات
    const candidate = chars.join('');
    return validateStrongPassword(candidate).valid ? candidate : `${getRandomChar(upper)}${getRandomChar(lower)}${getRandomChar(digits)}@${getRandomChar(all)}${getRandomChar(digits)}#${getRandomChar(lower)}${getRandomChar(upper)}${getRandomChar(digits)}`;
}
