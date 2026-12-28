export const PLAN_CHANNELS = [
  'instagram',
  'facebook',
  'linkedin',
  'x',
  'youtube',
  'tiktok',
  'snapchat',
  'telegram',
  'whatsapp',
] as const;
export type PlanChannel = (typeof PLAN_CHANNELS)[number];
export const PLAN_TYPES = ['image', 'carousel', 'reel', 'story'] as const;
export type PlanType = (typeof PLAN_TYPES)[number];
export const PLAN_STATUSES = ['idea', 'ready', 'sent', 'scheduled', 'published', 'failed'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];
export const CHANNEL_STATES = ['pending', 'published', 'failed'] as const;
export type ChannelState = (typeof CHANNEL_STATES)[number];

/** Comparable text: Arabic letter forms, vowel marks, digits, case, punctuation and spacing do not matter. */
export function fold(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const CHANNEL_WORDS: Record<PlanChannel, readonly string[]> = {
  instagram: ['instagram', 'ig', 'insta', 'انستجرام', 'انستغرام', 'انستا'],
  facebook: ['facebook', 'fb', 'فيسبوك', 'فيس بوك', 'فيس'],
  linkedin: ['linkedin', 'linked in', 'لينكدان', 'لينكد ان'],
  x: ['x', 'twitter', 'x twitter', 'تويتر', 'اكس'],
  youtube: ['youtube', 'yt', 'يوتيوب'],
  tiktok: ['tiktok', 'tik tok', 'تيك توك', 'تيكتوك'],
  snapchat: ['snapchat', 'snap', 'سناب شات', 'سناب'],
  telegram: ['telegram', 'تيليجرام', 'تلجرام', 'تليغرام'],
  whatsapp: ['whatsapp', 'whats app', 'واتساب', 'واتس اب'],
};
const TYPE_WORDS: Record<PlanType, readonly string[]> = {
  image: ['image', 'photo', 'post', 'صوره', 'بوست', 'تصميم'],
  carousel: ['carousel', 'كاروسيل', 'كاروسل'],
  reel: ['reel', 'reels', 'video', 'ريل', 'ريلز', 'فيديو'],
  story: ['story', 'stories', 'ستوري', 'قصه'],
};
const STATUS_WORDS: Record<PlanStatus, readonly string[]> = {
  idea: ['idea', 'draft', 'فكره', 'مسوده'],
  ready: ['ready', 'جاهز', 'جاهز للنشر'],
  sent: ['sent', 'in one os', 'على one os', 'اتبعت'],
  scheduled: ['scheduled', 'مجدول', 'تمت الجدوله'],
  published: ['published', 'posted', 'done', 'تم النشر', 'منشور', 'نزل'],
  failed: ['failed', 'فشل', 'فشل النشر'],
};
const finder = <K extends string>(words: Record<K, readonly string[]>) => {
  const map = new Map<string, K>();
  for (const key of Object.keys(words) as K[]) for (const w of words[key]) map.set(fold(w), key);
  return (text: string): K | null => map.get(fold(text)) ?? null;
};
export const findChannel = finder(CHANNEL_WORDS);
export const findType = finder(TYPE_WORDS);
export const findStatus = finder(STATUS_WORDS);
