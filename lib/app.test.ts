import { load } from 'cheerio';
import { http, HttpResponse } from 'msw';
import Parser from 'rss-parser';
import undici from 'undici';
import { describe, expect, it, vi } from 'vitest';

import app from '@/app';
import { config } from '@/config';
import { parseContent, parseTimestamp } from '@/routes/t66y/utils';
import weibo2Utils from '@/routes/weibo2/utils';
import { parseTimestamp as parseZhihuTimestamp } from '@/routes/zhihu2/utils';
import server from '@/setup.test';
import decodeEmails from '@/utils/decode-utils';
import { parseDate } from '@/utils/time';

describe('index', () => {
    it('exports app entrypoint', () => {
        expect(app.request).toBeInstanceOf(Function);
    });

    it('serve index', async () => {
        const res = await app.request('/');
        expect(res.status).toBe(200);
        expect(await res.text()).toContain('Welcome to RSSHub!');
    });
});

describe('request-rewriter', () => {
    it('should rewrite request', async () => {
        const fetchSpy = vi.spyOn(undici, 'fetch');
        await app.request('/test/httperror');

        // headers
        const request = fetchSpy.mock.lastCall?.[0];
        if (!(request instanceof undici.Request)) {
            throw new TypeError('the rewriter did not call undici fetch with a Request');
        }
        expect(request.headers.get('user-agent')).toMatch(/Chrome/);
    });
});

describe('route parameters', () => {
    it('should keep a decoded path parameter inside its upstream path segment', async () => {
        const requestedPaths: string[] = [];
        server.use(
            http.get('https://api.github.com/*', ({ request }) => {
                requestedPaths.push(new URL(request.url).pathname);
                return HttpResponse.json([]);
            })
        );

        // Hono decodes %2F, so the route must re-encode :user before building the API URL
        await app.request('/github/repos/..%2Fuser');

        expect(requestedPaths).toEqual(['/users/..%2Fuser/repos']);
    });
});

it('preserves the Weibo response envelope for card parsing and cookie verification', async () => {
    const body = { ok: 1, data: { cards: [{ mblog: { id: 1 } }] } };
    server.use(http.get('https://m.weibo.cn/api/container/getIndex', () => HttpResponse.json(body)));
    expect((await weibo2Utils.fetchUserTimeline('123', 1, '')).data).toEqual(body);
    expect((await weibo2Utils.fetchUserProfile('123', '')).data).toEqual(body);
});

it('normalizes Zhihu timestamps without inventing missing dates', () => {
    expect(parseZhihuTimestamp(1_700_000_000)?.epochMilliseconds).toBe(1_700_000_000_000);
    expect(parseZhihuTimestamp(1_700_000_000_000)?.epochMilliseconds).toBe(1_700_000_000_000);
    expect(parseZhihuTimestamp(0)).toBeUndefined();
});

it('decodes protected email links and labels as text', () => {
    const $ = load('<a href="/cdn-cgi/l/email-protection#01604163"><span data-cfemail="01604163"></span></a>');
    decodeEmails($);
    expect($('a').attr('href')).toBe('mailto:a@b');
    expect($('a').text()).toBe('a@b');
});

describe('t66y content parser', () => {
    it('accepts seconds with or without an s suffix', () => {
        expect(parseTimestamp('1700000000s')?.epochMilliseconds).toBe(1_700_000_000_000);
        expect(parseTimestamp('1700000000')?.epochMilliseconds).toBe(1_700_000_000_000);
        expect(parseTimestamp(undefined)).toBeUndefined();
    });

    it('allows an empty feed only when valid threads are filtered out', async () => {
        server.use(
            http.get('https://www.t66y.com/thread0806.php', ({ request }) => {
                const row = new URL(request.url).searchParams.get('fid') === '901' ? '<tr class="tr3"><td class="tal"><h3><a href="/read.php?tid=9">每日动图</a></h3></td></tr>' : '';
                return HttpResponse.html(`<table id="ajaxtable"><tbody></tbody><tbody>${row}</tbody></table>`);
            })
        );
        expect((await app.request('/t66y/901')).status).toBe(200);
        expect((await app.request('/t66y/902')).status).toBe(503);
    });

    it('converts wrapped Sendvid embeds to iframes', () => {
        const html = '<div class="tpc_content"><a href="https://2023.redircdn.com/?https://sendvid______com/embed/hgwxh2nz&amp;z">[點擊這里打開新視窗]</a></div>';
        const $ = load(parseContent(load(html)) ?? '');

        expect($('iframe').attr('src')).toBe('https://sendvid.com/embed/hgwxh2nz');
        expect($('iframe').attr('allowfullscreen')).toBe('');
        expect($('a')).toHaveLength(0);
    });
});

const parser = new Parser();

it('keeps news and blog articles with their bodies and applies the requested order and limit', async () => {
    const news = 'https://news.creaders.net/us/2026/12/03/1.html';
    const blog = 'https://blog.creaders.net/u/1/202612/2.html';
    const pages = new Map([
        [
            'https://news.creaders.net/headline/',
            `<ul class="newslist"><li><a></a><a href="${news}">News</a><time>2026-12-03 21:00</time></li><li class="hr"></li><li><a></a><a href="null">Unavailable</a></li><li><a></a><a href="javascript:void(0);" onclick="newsnlink(2,'${blog}')">Blog</a><time>2026-12-03 22:00</time></li></ul>`,
        ],
        [news, '<div id="newsContent"><p>News body</p></div>'],
        [blog, '<table><tr><td class="diary_content"><p>Blog body</p></td></tr></table>'],
    ]);
    server.use(...[...pages].map(([url, html]) => http.get(url, () => HttpResponse.html(html))));
    const feed = async (query: string) => {
        const response = await app.request(`/creaders/headline?${query}`);
        expect(response.status).toBe(200);
        return (await parser.parseString(await response.text())).items;
    };
    const expectedNews = { title: 'News', link: news, content: '<p>News body</p>' };
    const expectedBlog = { title: 'Blog', link: blog, content: '<p>Blog body</p>' };
    expect(await feed('sorted=false')).toMatchObject([expectedNews, expectedBlog]);
    expect(await feed('limit=1')).toMatchObject([expectedBlog]);
});

it('loads GameKee article bodies from a protocol-relative CDN address', async () => {
    const cdn = '//api-cdn.gamekee.com/wiki2.0/pro/50388/content/999001.json?v=1';
    let cdnUrl = '';
    let cdnReferer = '';
    server.use(
        http.get('https://www.gamekee.com/v1/index/newsList', () => HttpResponse.json({ code: 0, data: [{ id: 999001, title: 'CDN', created_at: 1_764_800_000 }] })),
        http.get('https://www.gamekee.com/v1/content/detail/999001', () =>
            HttpResponse.json({
                code: 0,
                data: { editor_type: 1, content: '', content_json: '', content_cdn: cdn, user: { username: 'gk' }, updated_at: 1_764_800_000 },
            })
        ),
        http.get('https://api-cdn.gamekee.com/wiki2.0/pro/50388/content/999001.json', ({ request }) => {
            cdnUrl = request.url;
            cdnReferer = request.headers.get('referer') ?? '';
            if (cdnReferer !== 'https://www.gamekee.com/') {
                return new HttpResponse(null, { status: 567 });
            }
            return HttpResponse.json({ content: [{ type: 'paragraph', children: [{ text: 'CDN body' }] }] });
        })
    );
    const response = await app.request('/gamekee/news?limit=1');
    expect(response.status).toBe(200);
    expect(cdnUrl).toBe(`https:${cdn}`);
    expect(cdnReferer).toBe('https://www.gamekee.com/');
    expect((await parser.parseString(await response.text())).items).toMatchObject([{ title: 'CDN', content: '<p>CDN body</p>' }]);
});

it('loads GamerSky lists without a GamerSky referer', async () => {
    const rejectOwnReferer = (body: string) => (({ request }) => (new URL(request.headers.get('referer')!).hostname.endsWith('gamersky.com') ? HttpResponse.error() : HttpResponse.text(body))) satisfies Parameters<typeof http.get>[1];
    const article = 'https://www.gamersky.com/news/202612/1.shtml';
    const list = JSON.stringify({ body: `<li><a class="tt" href="${article}">News</a><div class="time">2026-12-12 11:37</div></li>` });
    const activity = JSON.stringify({
        body: '<div class="cmt-list" data-time="2026-12-12 11:37"><a class="uname" href="https://i.gamersky.com/u/1/">User</a><div class="qzcmt-content-tit"><a href="https://club.gamersky.com/activity/1">Post</a></div></div>',
    });
    server.use(
        http.get('https://db2.gamersky.com/LabelJsonpAjax.aspx', rejectOwnReferer(list)),
        http.get('https://i.gamersky.com/u/api/v2/GetUserContent', rejectOwnReferer(`(${activity});`)),
        http.get('https://club.gamersky.com/activity/1', rejectOwnReferer('<div class="qzcmt-content-txt"><p>Post body</p></div>')),
        http.get(article, () => HttpResponse.html('<div class="Mid2L_con"><p>News body</p></div>'))
    );
    const items = async (path: string) => {
        const response = await app.request(path);
        expect(response.status).toBe(200);
        return (await parser.parseString(await response.text())).items;
    };
    expect(await items('/gamersky/news/pc')).toMatchObject([{ title: 'News', link: article, content: '<p>News body</p>' }]);
    expect(await items('/gamersky/user/1/detail')).toMatchObject([{ title: 'Post', link: 'https://club.gamersky.com/activity/1', content: '<p>Post body</p>' }]);
});

it('titles Xueqiu posts without a title after their text', async () => {
    const post = { title: '', text: '<b>Post</b> text', description: '<b>Post</b> text', created_at: 1_764_800_000_000, target: '/1/2', user: { screen_name: 'User' } };
    server.use(
        http.get('https://www.xueqiu.com/', () => HttpResponse.html('')),
        http.get('https://api.xueqiu.com/statuses/hots.json', () => HttpResponse.json([post])),
        http.get('https://api.xueqiu.com/favorites.json', () => HttpResponse.json({ list: [post] })),
        http.get('https://api.xueqiu.com/statuses/original/show.json', () => HttpResponse.json({ user: post.user }))
    );
    const items = async (path: string) => {
        const response = await app.request(path);
        expect(response.status).toBe(200);
        return (await parser.parseString(await response.text())).items;
    };
    expect(await items('/xueqiu/hots')).toMatchObject([{ title: 'Post text', link: 'https://xueqiu.com/1/2' }]);
    expect(await items('/xueqiu/favorite/1')).toMatchObject([{ title: 'Post text', link: 'https://xueqiu.com/1/2' }]);
});

it('builds nhentai feeds from the v2 API', async () => {
    server.use(
        http.get('https://nhentai.net/api/v2/cdn', () => HttpResponse.json({ image_servers: ['https://i1.nhentai.net'] })),
        http.get('https://nhentai.net/api/v2/tags/language/chinese', () => HttpResponse.json({ id: 29963 })),
        http.get('https://nhentai.net/api/v2/galleries/tagged', ({ request }) =>
            HttpResponse.json({ result: new URL(request.url).searchParams.get('tag_id') === '29963' ? [{ id: 999001, english_title: 'Gallery', thumbnail: 'galleries/9/thumb.webp' }] : [] })
        ),
        http.get('https://nhentai.net/api/v2/galleries/999001', () => HttpResponse.json({ title: { english: 'Gallery', japanese: 'ギャラリー' }, upload_date: 1_764_800_000, pages: [{ path: 'galleries/9/1.webp' }] }))
    );
    const feed = async (path: string) => {
        const response = await app.request(path);
        expect(response.status).toBe(200);
        return (await parser.parseString(await response.text())).items;
    };
    const link = 'https://nhentai.net/g/999001/';
    expect(await feed('/nhentai/index/language/chinese')).toMatchObject([{ title: 'Gallery', link, content: expect.stringContaining('<img src="https://i1.nhentai.net/galleries/9/1.webp"') }]);
    expect(await feed('/nhentai/index/language/chinese/detail')).toMatchObject([{ title: 'ギャラリー', link, content: expect.stringContaining('<img src="https://i1.nhentai.net/galleries/9/1.webp"') }]);
});

const redirectStatuses = new Set([301, 302, 303, 307, 308]);

const requestRoute = async (path: string, hop = 0): Promise<Response> => {
    const response = await app.request(path);
    const location = response.headers.get('location');
    if (redirectStatuses.has(response.status) && location && hop < 5) {
        return requestRoute(location, hop + 1);
    }
    return response;
};

process.env.ALLOW_USER_SUPPLY_UNSAFE_DOMAIN = 'true';

const routes = {
    '/test/:id': '/test/1',
};
if (process.env.FULL_ROUTES_TEST) {
    const { namespaces } = await import('@/registry');
    for (const namespace in namespaces) {
        for (const route in namespaces[namespace].routes) {
            const requireConfig = namespaces[namespace].routes[route].features?.requireConfig;
            let configs;
            if (Array.isArray(requireConfig)) {
                configs = requireConfig
                    .filter((config) => !config.optional)
                    .map((config) => config.name)
                    .filter((name) => name !== 'ALLOW_USER_SUPPLY_UNSAFE_DOMAIN');
            }
            if (namespaces[namespace].routes[route].example && !configs?.length) {
                routes[`/${namespace}${route}`] = namespaces[namespace].routes[route].example;
            }
        }
    }
}

async function checkRSS(response) {
    const checkDate = (date) => {
        expect(date).toEqual(expect.any(String));
        const age = Temporal.Now.instant().epochMilliseconds - parseDate(date)!.epochMilliseconds;
        expect(age).toBeGreaterThan(-1000 * 60 * 60 * 24 * 5);
        expect(age).toBeLessThan(1000 * 60 * 60 * 24 * 30 * 12 * 10);
    };

    const parsed = await parser.parseString(await response.text());

    expect(parsed).toEqual(expect.any(Object));
    expect(parsed.title).toEqual(expect.any(String));
    expect(parsed.title).not.toBe('RSSHub');
    expect(parsed.description).toEqual(expect.any(String));
    expect(parsed.link).toEqual(expect.any(String));
    expect(parsed.lastBuildDate).toEqual(expect.any(String));
    expect(parsed.ttl).toEqual(Math.trunc(config.cache.routeExpire / 60) + '');
    expect(parsed.items).toEqual(expect.any(Array));
    checkDate(parsed.lastBuildDate);

    // check items
    const guids: Array<string | undefined> = [];
    for (const item of parsed.items) {
        expect(item).toEqual(expect.any(Object));
        expect(item.title).toEqual(expect.any(String));
        expect(item.link).toEqual(expect.any(String));
        expect(item.content).toEqual(expect.any(String));
        expect(item.guid).toEqual(expect.any(String));
        if (item.pubDate) {
            expect(item.pubDate).toEqual(expect.any(String));
            checkDate(item.pubDate);
        }

        // guid must be unique
        expect(guids).not.toContain(item.guid);
        guids.push(item.guid);
    }
}

describe('routes', () => {
    for (const route in routes) {
        it.concurrent(
            route,
            {
                timeout: 60000,
            },
            async () => {
                const response = await requestRoute(routes[route]);
                expect(response.status).toBe(200);
                await checkRSS(response);
            }
        );
    }
});

describe('forum sources', () => {
    it('reads wrapped RSS when LINUX DO returns a challenge', async () => {
        server.use(
            http.get('https://linux.do/latest.rss', () => HttpResponse.html('<html>Challenge</html>')),
            http.get('https://markdown.new/https://linux.do/latest.rss', () =>
                HttpResponse.text(
                    'Title: Converted Content\n\nMarkdown Content:\n```\n<rss version="2.0"><channel><title>LINUX DO</title><item><title>Topic</title><link>https://linux.do/t/1</link><description>Body</description></item></channel></rss>\n```'
                )
            )
        );
        const response = await app.request('/linuxdo/latest');
        expect(response.status).toBe(200);
        expect((await new Parser().parseString(await response.text())).items[0].title).toBe('Topic');
    });

    it('resolves relative forum threads under /2048/ and skips pinned topics', async () => {
        server.use(
            http.get('https://hjd2048.com/2048/thread.php', () =>
                HttpResponse.html(
                    '<table><tr class="tr3 t_one"><td><img title="置顶帖标志"><a class="subject" href="pin.php">Pinned</a></td></tr><tr class="tr3 t_one"><td><a class="subject" href="read.php?tid=42">Topic</a></td></tr></table>'
                )
            ),
            http.get('https://hjd2048.com/2048/read.php', () => HttpResponse.html('<div class="tpc_content">Forum body</div>'))
        );
        const response = await app.request('/2048hjd/135');
        expect(response.status).toBe(200);
        const feed = await new Parser().parseString(await response.text());
        expect(feed.items).toHaveLength(1);
        expect(feed.items[0].link).toBe('https://hjd2048.com/2048/read.php?tid=42');
        expect(feed.items[0].content).toContain('Forum body');
    });
});
