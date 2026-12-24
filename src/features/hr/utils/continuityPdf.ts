// Render locally at a fixed width, independent of app print CSS and device viewport.
export async function createLetterPdf(html: string) {
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;left:-9999px;top:0;width:210mm;height:297mm;border:0;pointer-events:none';
    try {
        const loaded = new Promise<void>((resolve, reject) => {
            frame.onload = () => resolve();
            frame.onerror = () => reject(new Error('تعذر تحميل الكتاب'));
        });
        frame.srcdoc = '<!doctype html><html dir="rtl" lang="ar"><body style="margin:0;background:white;-webkit-text-size-adjust:100%;text-size-adjust:100%">' + html + '</body></html>';
        document.body.appendChild(frame);
        const [, { default: capture }, { PDFDocument }] = await Promise.all([loaded, import('html2canvas'), import('pdf-lib')]);
        const doc = frame.contentDocument!;
        const page = doc.querySelector<HTMLElement>('.page-container')!;
        await Promise.all([doc.fonts.ready, ...Array.from(doc.images, img => img.decode())]);
        if (!page?.offsetHeight || !page.innerText.trim()) throw new Error('تعذر تجهيز نص المستند');
        page.style.maxHeight = 'none';
        const canvas = await capture(page, {scale: 3, backgroundColor: '#ffffff', logging: false, windowWidth: 794, windowHeight: 1123});
        const ctx = canvas.getContext('2d')!;
        const body = page.querySelector<HTMLElement>('.body-paragraph')!;
        const box = body.getBoundingClientRect();
        const top = Math.round((box.top-page.getBoundingClientRect().top)*3);
        const pixels = ctx.getImageData(0,top,canvas.width,Math.max(1,Math.floor(box.height*3))).data;
        let ink = 0;
        for (let i=0; i<pixels.length; i+=4) if (pixels[i]<160 && pixels[i+3]>0) ink++;
        if (ink < 200) throw new Error('تعذر رسم متن الكتاب. لم يتم توثيق الطباعة');
        const jpeg = canvas.toDataURL('image/jpeg', 0.96);
        canvas.width = canvas.height = 0;
        const pdf = await PDFDocument.create();
        const picture = await pdf.embedJpg(jpeg);
        const sheet = pdf.addPage([595.28,841.89]);
        const {width,height} = picture.scaleToFit(516,784);
        sheet.drawImage(picture,{width,height,x:(sheet.getWidth()-width)/2,y:(sheet.getHeight()-height)/2});
        const bytes = await pdf.save();
        return {jpeg, file:new Blob([new Uint8Array(bytes)],{type:'application/pdf'})};
    } finally {
        frame.remove();
    }
}

// Desktop printing keeps the original, selectable text. Use a separate shadow
// tree so the app's print rules cannot hide the letter or expose notifications.
function mountDesktopPrint(html: string) {
    const host = document.createElement('section');
    host.id = 'continuity-print-host';
    host.setAttribute('aria-hidden', 'true');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = html;
    const style = document.createElement('style');
    style.textContent = `
        #continuity-print-host {
            all: initial; display: block; position: fixed; left: -10000px; top: 0;
            width: 186mm; visibility: hidden; pointer-events: none;
        }
        @media print {
            @page { size: A4 portrait; margin: 8mm 12mm; }
            html, body {
                display: block !important; position: static !important;
                width: auto !important; height: auto !important; min-height: 0 !important;
                padding: 0 !important; margin: 0 !important; overflow: visible !important;
                background: white !important; transform: none !important;
            }
            body > :not(#continuity-print-host), body::before, body::after,
            dialog::backdrop { display: none !important; }
            body > #continuity-print-host {
                display: block !important; position: static !important;
                width: 100% !important; visibility: visible !important;
            }
        }
    `;
    document.head.appendChild(style);
    document.body.appendChild(host);
    return () => {
        host.remove();
        style.remove();
    };
}

export async function printContinuityDocument(html: string, confirmReceipt = false, docName = 'تأييد'): Promise<boolean> {
    const { jpeg, file } = await createLetterPdf(html);
    if (document.getElementById('continuity-pdf-dialog')) throw new Error('يوجد مستند مفتوح للطباعة بالفعل');
    const dialog = document.createElement('dialog');
    dialog.id = 'continuity-pdf-dialog';
    dialog.dir = 'rtl';
    dialog.setAttribute('aria-label', `معاينة ${docName}`);
    dialog.style.cssText = 'margin:auto;border:0;padding:0;border-radius:14px;background:#e2e8f0;width:min(96vw,780px);height:92dvh;max-height:94vh;color:#0f172a';
    dialog.innerHTML = `<section style="display:flex;flex-direction:column;height:100%">
        <style>
            #continuity-pdf-dialog :is(button,a) { padding:10px;border-radius:8px;cursor:pointer;line-height:1.5 }
            #continuity-pdf-dialog button:disabled { opacity:.48;cursor:default }
            #continuity-pdf-dialog [hidden] { display:none!important }
        </style>
        <header style="display:flex;align-items:center;justify-content:space-between;background:white;padding:8px 12px">
            <strong>معاينة ${docName} • A4</strong><button type="button" data-close>إغلاق ✕</button>
        </header>
        <div style="overflow:auto;flex:1;padding:10px"><img alt="معاينة الكتاب" style="width:100%;background:white;padding:5% 6%;box-sizing:border-box"></div>
        <footer style="background:white;padding:12px;text-align:center;font-size:14px;max-height:48%;overflow:auto">
            <p role="status" style="margin-bottom:10px">يمكنك تنزيل الملف وطباعته أو مشاركته من جهازك.</p>
            <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center">
                <button type="button" data-print style="background:#1d4ed8;color:white">طباعة مباشرة</button>
                <a target="_blank" rel="noopener" style="border:1px solid #64748b">فتح PDF</a>
                <a download="${docName}.pdf" style="background:#0f766e;color:white">تنزيل PDF</a>
                <button type="button" data-share style="background:#1d4ed8;color:white">مشاركة PDF</button>
                <button type="button" data-confirm disabled style="border:1px solid #64748b">أؤكد إتمام الطباعة</button>
            </div>
        </footer></section>`;
    const url = URL.createObjectURL(file);
    let removePrintHost: (() => void) | undefined;
    try {
        dialog.querySelector('img')!.src = jpeg;
        const confirm = dialog.querySelector<HTMLButtonElement>('[data-confirm]')!;
        const native = dialog.querySelector<HTMLButtonElement>('[data-print]')!;
        const share = dialog.querySelector<HTMLButtonElement>('[data-share]')!;
        const status = dialog.querySelector<HTMLElement>('[role=status]')!;
        confirm.hidden = !confirmReceipt;
        let opened = false;
        const enableReceipt = () => {
            opened = true;
            confirm.disabled = false;
            if (confirmReceipt) status.textContent = 'أكّد فقط بعد إتمام الطباعة. الإغلاق لا يسجّل طباعة.';
        };
        dialog.querySelectorAll('a').forEach(link => {
            link.href = url;
            link.onclick = enableReceipt;
        });
        const payload = { files: [new File([file], `${docName}.pdf`, { type: 'application/pdf' })] };
        share.hidden = !navigator.share || !navigator.canShare?.(payload);
        share.onclick = async () => {
            try {
                await navigator.share(payload);
                enableReceipt();
            } catch (error) {
                if (!(error instanceof DOMException && error.name === 'AbortError')) {
                    status.textContent = 'تعذرت المشاركة المباشرة. نزّل الملف وشاركه من جهازك.';
                }
            }
        };
        native.hidden = !window.matchMedia('(pointer: fine)').matches || /Android|iPhone|iPad/i.test(navigator.userAgent);
        if (!native.hidden) {
            removePrintHost = mountDesktopPrint(html);
            native.onclick = () => {
                window.print();
                enableReceipt();
            };
        }
        dialog.querySelector<HTMLButtonElement>('[data-close]')!.onclick = () => dialog.close();
        confirm.onclick = () => { if (opened && confirmReceipt) dialog.close('printed'); };
        document.body.appendChild(dialog);
        dialog.showModal();
        await new Promise<void>(resolve => dialog.addEventListener('close', () => resolve(), { once: true }));
        return confirmReceipt ? dialog.returnValue === 'printed' : opened;
    } finally {
        removePrintHost?.();
        dialog.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
}
