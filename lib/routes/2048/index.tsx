import { load } from 'cheerio';

import type { DataItem, Route } from '@/types';
import cache from '@/utils/cache';
import ofetch from '@/utils/ofetch';
import { parseDate } from '@/utils/time';

export const route: Route = {
    path: '/:id?',
    radar: [{ source: ['hjd2048.com/2048/thread.php?fid=:id', 'hjd2048.com/2048/thread.php?fid-:id.html', 'hjd2048.com/thread.php?fid-:id.html'] }],
    categories: ['multimedia'],
    example: '/2048/2',
    parameters: { id: '板块 ID, 见下表，默认为最新合集，即 `3`，亦可在 URL 中找到, 例如, `thread.php?fid-3.html`中, 板块 ID 为`3`' },
    features: {
        requireConfig: false,
        requirePuppeteer: false,
        antiCrawler: false,
        supportBT: true,
        supportPodcast: false,
        supportScihub: false,
        nsfw: true,
    },
    name: '论坛',
    maintainers: ['nczitzk'],
    handler,
    description: `| 最新合集 | 亞洲無碼 | 日本騎兵 | 歐美新片 | 國內原創 | 中字原創 | 三級寫真 |
| -------- | -------- | -------- | -------- | -------- | -------- | -------- |
| 3        | 4        | 5        | 13       | 15       | 16       | 18       |

| 有碼.HD | 亞洲 SM.HD | 日韓 VR/3D | 歐美 VR/3D | S-cute / Mywife / G-area |
| ------- | ---------- | ---------- | ---------- | ------------------------ |
| 116     | 114        | 96         | 97         | 119                      |

| 網友自拍 | 亞洲激情 | 歐美激情 | 露出偷窺 | 高跟絲襪 | 卡通漫畫 | 原創达人 |
| -------- | -------- | -------- | -------- | -------- | -------- | -------- |
| 23       | 24       | 25       | 26       | 27       | 28       | 135      |

| 唯美清純 | 网络正妹 | 亞洲正妹 | 素人正妹 | COSPLAY | 女优情报 | Gif 动图 |
| -------- | -------- | -------- | -------- | ------- | -------- | -------- |
| 21       | 274      | 276      | 277      | 278     | 29       |          |

| 獨家拍攝 | 稀有首發 | 网络见闻 | 主播實錄 | 珍稀套圖 | 名站同步 | 实用漫画 |
| -------- | -------- | -------- | -------- | -------- | -------- | -------- |
| 213      | 94       | 283      | 111      | 88       | 131      | 180      |

| 网盘二区 | 网盘三区 | 分享福利 | 国产精选 | 高清福利 | 高清首发 | 多挂原创 |
| -------- | -------- | -------- | -------- | -------- | -------- | -------- |
| 72       | 272      | 195      | 280      | 79       | 216      | 76       |

| 磁链迅雷 | 正片大片 | H-GAME | 有声小说 | 在线视频 | 在线快播影院 |
| -------- | -------- | ------ | -------- | -------- | ------------ |
| 43       | 67       | 66     | 55       | 78       | 279          |

| 综合小说 | 人妻意淫 | 乱伦迷情 | 长篇连载 | 文学作者 | TXT 小说打包 |
| -------- | -------- | -------- | -------- | -------- | ------------ |
| 48       | 103      | 50       | 54       | 100      | 109          |

| 聚友客栈 | 坛友自售 |
| -------- | -------- |
| 57       | 136      |`,
};

function handler(ctx) {
    const id = ctx.req.param('id') ?? '3';

    return getForum(id);
}

async function getMirror(id: string) {
    // 获取地址发布页指向的 URL
    const domainInfo = await cache.tryGet('2048:domainInfo:fby.tfzqs88.com', async () => {
        const response = await ofetch('https://fby.tfzqs88.com');
        const $ = load(response);
        const targetUrl = $('a[href="/lt1.php"], a[href="/bbs.php"]').first().attr('href');

        if (!targetUrl) {
            throw new Error('The 2048 address page did not contain a forum link.');
        }
        return { url: new URL(targetUrl, 'https://fby.tfzqs88.com').href };
    });
    // 获取重定向后的url
    const redirectResponse = await ofetch.raw(domainInfo.url);
    const redirected = await cache.tryGet(
        `2048:redirected:${new URL(redirectResponse.url).host}`,
        async () => {
            const captchaPage = await ofetch(redirectResponse.url);
            const $captcha = load(captchaPage);
            // Extract the value of safeid from the $captcha HTML content
            const safeidMatch = $captcha.html()?.match(/var\s+safeid\s*=\s*'([^']+)'/);
            const safeid = safeidMatch ? safeidMatch[1] : undefined;
            return {
                url: redirectResponse.url,
                safeid,
            };
        },
        86400, // fixed cookie duration: 24 hours
        false
    );
    const currentUrl = new URL(`thread.php?fid-${id}.html`, redirected.url).href;

    const response = await ofetch.raw(currentUrl, {
        headers: {
            cookie: `_safe=${redirected.safeid}`,
        },
    });

    return { $: load(response._data ?? ''), currentUrl: response.url, isDirect: false, safeid: redirected.safeid };
}

async function getDirect(id: string) {
    const response = await ofetch.raw<string, 'text'>(`https://hjd2048.com/2048/thread.php?fid=${id}&page=1`, { responseType: 'text', retry: 0, timeout: 5000 });
    const $ = load(response._data ?? '');
    if (!$('.tr3.t_one a.subject[href]').length) {
        throw new Error('No forum topics found on hjd2048.com.');
    }
    return { $, currentUrl: response.url, isDirect: true, safeid: undefined };
}

async function getBoard(id: string, preferDirect: boolean) {
    if (preferDirect) {
        try {
            return await getDirect(id);
        } catch {
            return getMirror(id);
        }
    }
    return getMirror(id);
}

export async function getForum(id: string, direct?: { label?: string; limit: number }) {
    const { $, currentUrl, isDirect, safeid } = await getBoard(id, !!direct);
    const origin = new URL(currentUrl).origin;
    $('#shortcut').remove();
    if (!isDirect) {
        $('tr[onmouseover="this.className=\'tr3 t_two\'"]').remove();
    }
    const rows = isDirect ? $('.tr3.t_one') : $('#ajaxtable tbody .tr2').last().nextAll('.tr3');
    const list = rows
        .not(':has(img[title="置顶帖标志"])')
        .toArray()
        .flatMap((row): Array<DataItem & { link: string; guid: string }> => {
            const subject = $(row).find('a.subject').first();
            const href = subject.attr('href');
            if (!href || !URL.canParse(href, currentUrl)) {
                return [];
            }
            const url = new URL(href, currentUrl);
            if (url.origin !== origin) {
                return [];
            }
            return [
                {
                    title: subject.text(),
                    link: url.href,
                    author: $(row).find('a.bl').first().text(),
                    guid: `https://hjd2048.com/2048/${url.pathname.replace(/^\/(?:2048\/)?/, '')}${url.search}`,
                },
            ];
        })
        .slice(0, direct?.limit);

    const items = await Promise.all(
        list.map((item) =>
            cache.tryGet(item.link, async () => {
                const detailResponse = await ofetch(item.link, {
                    headers: safeid ? { cookie: `_safe=${safeid}` } : {},
                });

                const content = load(detailResponse);

                content('.ads, .tips').remove();
                content('img[src^="images/"]').remove();

                content('ignore_js_op').each((_, el) => {
                    const $el = content(el);

                    // // 优先处理视频链接
                    // const videoLink = $el.find('a[href*=".mp4"], a[href*=".webm"], a[href*=".m4v"]').first();
                    // const videoHref = videoLink.attr('href');
                    // if (videoHref) {
                    //     content(el).replaceWith(`<video controls style="max-width: 100%;" src="${videoHref}"></video>`);
                    //     return;
                    // }
                    //
                    // // 处理图片
                    // const img = $el.find('img');
                    // const originalSrc = img.attr('data-original');
                    // const fallbackSrc = img.attr('src');
                    // const imgSrc = originalSrc || fallbackSrc;
                    // if (imgSrc) {
                    //     content(el).replaceWith(`<img src="${imgSrc}">`);
                    //     return;
                    // }

                    // 处理图片
                    const img = $el.find('img');
                    if (img) {
                        const originalSrc = img.attr('data-original');
                        const fallbackSrc = img.attr('src');
                        const imgSrc = originalSrc || fallbackSrc;
                        if (imgSrc) {
                            content(el).replaceWith(`<img src="${imgSrc}">`);
                            return;
                        }
                    }
                    // 既无视频也无图片，保留原始内容
                    content(el).replaceWith($el.html() || '');
                });

                item.author = content('.fl.black').first().text() || item.author;
                const date = content('.tiptop.cc > .fl.gray, span.fl.gray').first().attr('title');
                if (date) {
                    item.pubDate = parseDate(date, 8);
                }

                const readTpc = content('#read_tpc, .tpc_content').first();
                const copyLink = content('#copytext')?.first()?.text();
                const readTpcHtml = readTpc.html() ?? '';
                const magnetText = readTpc.find('.magnet-text').first().text().trim();

                // Extract enclosure: rmdown.com (fetch page for magnet) | magnet from 哈希校验 | copyLink
                const rmdownLink = readTpc.find('a[href*="rmdown.com/link.php"]').attr('href');
                const rmdownUrl = rmdownLink ? new URL(rmdownLink, 'https://www.rmdown.com/') : null;
                // the link is user-written, only follow it on rmdown.com
                const enclosureHref = rmdownUrl && ['http:', 'https:'].includes(rmdownUrl.protocol) && (rmdownUrl.hostname === 'rmdown.com' || rmdownUrl.hostname.endsWith('.rmdown.com')) ? rmdownUrl.href : null;

                if (enclosureHref) {
                    const rmdownPage = await cache.tryGet(`2048:rmdown:${enclosureHref}`, () => ofetch(enclosureHref, { publicOnly: true }));
                    const btihMatch = rmdownPage.match(/Code:\s*([a-fA-F0-9]{40})/);
                    const magnetUrl = btihMatch ? `magnet:?xt=urn:btih:${btihMatch[1]}` : null;
                    if (magnetUrl) {
                        item.enclosure_url = magnetUrl;
                        item.enclosure_type = 'x-scheme-handler/magnet';
                    }
                }
                if (!item.enclosure_url) {
                    const hashMatch = readTpcHtml.match(/哈希校验[^;]*;\s*([a-f0-9]{40})\s*[;；]/i);
                    const magnetFromHash = hashMatch ? `magnet:?xt=urn:btih:${hashMatch[1]}` : null;
                    const magnetFromText = magnetText.match(/magnet:\?xt=urn:btih:[^\s"'<>]+/)?.[0];
                    const magnetLink = magnetFromText ?? readTpcHtml.match(/magnet:\?xt=urn:btih:[^\s"'<>]+/)?.[0] ?? magnetFromHash ?? copyLink;
                    if (magnetLink?.startsWith('magnet')) {
                        item.enclosure_url = magnetLink;
                        item.enclosure_type = 'x-scheme-handler/magnet';
                    }
                }

                content('.showhide img').each((_, el) => {
                    readTpc.append(`<br><img style="max-width: 100%;" src="${content(el).attr('src')}">`);
                });

                item.description = readTpc.html();

                return item;
            })
        )
    );

    return {
        title: direct ? `人人为我论坛 - ${direct.label || $('#breadCrumb a').last().text() || id}` : `${$('#main #breadCrumb a').last().text()} - 2048核基地`,
        link: currentUrl,
        item: items,
    };
}
