import type { Route } from '@/types';
import ofetch from '@/utils/ofetch';
import RSSParser from '@/utils/rss-parser';
import { parseDate } from '@/utils/time';

const source = 'https://linux.do/latest.rss';

export const route: Route = {
    path: '/latest',
    radar: [{ source: ['linux.do/', 'linux.do/latest'] }],
    categories: ['bbs'],
    example: '/linuxdo/latest',
    features: { requireConfig: false, requirePuppeteer: false, antiCrawler: true, supportBT: false, supportPodcast: false, supportScihub: false },
    name: '最新话题',
    maintainers: ['wizos'],
    description: '优先读取官方 RSS，无法读取时通过 markdown.new 获取公开订阅源。',
    handler,
};

async function readFeed(url: string) {
    const text = await ofetch<string, 'text'>(url, { responseType: 'text', retry: 0, timeout: url === source ? 6000 : 20000 });
    const body = text.trim();
    const xml = body.startsWith('<') ? body : body.replace(/^[\s\S]*?Markdown Content:\s*```(?:xml)?\s*/u, '').replace(/\s*```$/u, '');
    if (!/^(?:<\?xml[^>]*>\s*)?<rss\b/u.test(xml) || !xml.endsWith('</rss>')) {
        throw new Error('Expected the LINUX DO latest RSS feed.');
    }
    return RSSParser.parseString(xml);
}

async function handler() {
    let feed;
    try {
        feed = await readFeed(source);
    } catch {
        feed = await readFeed(`https://markdown.new/${source}?method=browser`);
    }
    return {
        title: feed.title || 'LINUX DO - 最新话题',
        link: 'https://linux.do/latest',
        description: feed.description,
        image: 'https://linux.do/uploads/default/optimized/3X/9/d/9dd49731091ce8656e94433a26a3ef36062b3994_2_32x32.png',
        item: feed.items.map((item) => ({
            title: item.title || item.link || '',
            link: item.link,
            guid: item.guid,
            description: item.content,
            author: item.creator,
            category: item.categories,
            pubDate: item.pubDate ? parseDate(item.pubDate) : undefined,
        })),
    };
}
