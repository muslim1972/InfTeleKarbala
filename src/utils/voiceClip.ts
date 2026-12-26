// D286: جدار الوزارة يحجب webm وogg وmp3 وwav، ولا يمرر من الصوت إلا mp4 (فُحص حياً في 2026-12-26).
// الجهاز الذي لا يسجل mp4 يسجل بما لديه، ثم يُحوَّل المقطع هنا على الجهاز إلى mp4 حقيقي قبل الإرسال.
// AAC أولاً لأنه يُشغَّل على كل الأجهزة. إن لم يرمّزه المتصفح (Firefox) يُنقل Opus كما هو إلى حاوية mp4.
// بلا WebAssembly: سياسة CSP المنشورة تمنعه.
export async function sendableClip(clip: Blob): Promise<Blob> {
  if (!clip.size || clip.type === 'audio/mp4') return clip;
  const { BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, OGG, Output, WEBM, canEncodeAudio } = await import('mediabunny');
  const run = async (aac: boolean) => {
    const input = new Input({ source: new BlobSource(clip), formats: [WEBM, OGG] });
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
    const work = await Conversion.init({ input, output, video: { discard: true }, audio: aac ? { codec: 'aac', bitrate: 96000 } : {} });
    if (!work.isValid) throw new Error('Clip cannot be converted');
    await work.execute();
    if (!target.buffer?.byteLength) throw new Error('Empty clip');
    return new Blob([target.buffer], { type: 'audio/mp4' });
  };
  // دون 96 كيلوبت يرفضه Windows
  if (await canEncodeAudio('aac', { bitrate: 96000 }).catch(() => false)) {
    try { return await run(true); } catch { /* ينقل Opus كما هو */ }
  }
  return run(false);
}
