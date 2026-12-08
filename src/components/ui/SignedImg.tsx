import React from 'react';
import { useSignedStorageUrl } from '../../utils/storageUrlResolver';

export interface SignedImgProps extends Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src'> {
    src?: string | null;
}

/**
 * مكوّن <img> يحوّل روابط Supabase Storage الخاصة تلقائياً إلى روابط موقَّعة مؤقتة
 * مع دعم الكاش وتجميع الطلبات (Batching) داخل storageUrlResolver.
 */
export const SignedImg: React.FC<SignedImgProps> = ({ src, ...rest }) => {
    const resolvedSrc = useSignedStorageUrl(src);
    if (!resolvedSrc) return null;
    return <img src={resolvedSrc} {...rest} />;
};
