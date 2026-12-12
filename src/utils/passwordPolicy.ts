/**
 * ضوابط ومولّد كلمات المرور القوية (8 مراتب على الأقل، تتضمن حرفاً ورقماً ورمزاً خاصاً على الأقل)
 */

const LETTER_REGEX = /[A-Za-z]/;
const DIGIT_REGEX = /[0-9]/;
const SYMBOL_REGEX = /[~!@#$%^&*]/;

export interface PasswordValidationResult {
    valid: boolean;
    reason?: string;
    checks: {
        minLength: boolean;
        hasLetter: boolean;
        hasDigit: boolean;
        hasSymbol: boolean;
    };
}

export function validateStrongPassword(password: string): PasswordValidationResult {
    const val = (password || '').trim();
    const checks = {
        minLength: Array.from(val).length >= 8,
        hasLetter: LETTER_REGEX.test(val),
        hasDigit: DIGIT_REGEX.test(val),
        hasSymbol: SYMBOL_REGEX.test(val),
    };

    if (new TextEncoder().encode(val).length > 72) {
        return { valid: false, reason: 'الحد الأعلى لكلمة المرور 72 بايت.', checks };
    }
    if (!checks.minLength) {
        return {
            valid: false,
            reason: 'كلمة المرور يجب أن تتكون من 8 مراتب على الأقل.',
            checks,
        };
    }
    if (!checks.hasLetter) {
        return {
            valid: false,
            reason: 'كلمة المرور يجب أن تحتوي على حرف إنكليزي واحد على الأقل (A-Z).',
            checks,
        };
    }
    if (!checks.hasDigit) {
        return {
            valid: false,
            reason: 'كلمة المرور يجب أن تحتوي على رقم واحد على الأقل (0-9).',
            checks,
        };
    }
    if (!checks.hasSymbol) {
        return {
            valid: false,
            reason: 'كلمة المرور يجب أن تحتوي على رمز خاص واحد على الأقل (~ ! @ # $ % ^ & *).',
            checks,
        };
    }
    return { valid: true, checks };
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
