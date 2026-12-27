import { load } from 'cheerio';
import pMap from 'p-map';

import type { DataItem, Route } from '@/types';
import cache from '@/utils/cache';
import got from '@/utils/got';
import { getRouteLimit } from '@/utils/route-limit';

import { baseUrl, parseContent, parseTimestamp } from './utils';

export const route: Route = {
    path: '/:id/:type?/:search?',
    radar: [{ source: ['t66y.com/thread0806.php?fid=:id'] }, { source: ['www.t66y.com/thread0806.php?fid=:id'] }],
    categories: ['multimedia'],
    example: '/t66y/20/2',
    parameters: { id: '分区 id, 可在分区页 URL 中找到', type: '类型 id, 可在分区类型过滤后的 URL 中找到', search: '主题类型筛选，可在分区主题类型筛选后的 URL 中找到，默认为 `today`' },
    features: {
        requireConfig: false,
        requirePuppeteer: false,
        antiCrawler: true,
        supportBT: false,
        supportPodcast: false,
        supportScihub: false,
        nsfw: true,
    },
    name: '分区帖子',
    maintainers: ['zhboner', 'wizos'],
    handler,
    description: `> 注意：并非所有的分区都有子类型，可以参考成人文学交流区的 \`古典武侠\` 这一子类型。

| 亚洲无码原创区 | 亚洲有码原创区 | 欧美原创区 | 动漫原创区 | 国产原创区 |
| -------------- | -------------- | ---------- | ---------- | ---------- |
| 2              | 15             | 4          | 5          | 25         |

| 中字原创区 | 转帖交流区 | HTTP 下载区 | 在线成人区 |
| ---------- | ---------- | ----------- | ---------- |
| 26         | 27         | 21          | 22         |

| 技术讨论区 | 新时代的我们 | 达盖尔的旗帜 | 成人文学交流 |
| ---------- | ------------ | ------------ | ------------ |
| 7          | 8            | 16           | 20           |

**主题过滤**

> 因为该类型无法搭配子类型使用，所以使用时 \`type\` 子类型需使用 \`-999\` 占位

| 今日主题 | 热门主题 | 精华主题 | 原创主题 | 今日新作 |
| -------- | -------- | -------- | -------- | -------- |
| today    | hot      | digest   | 1        | 2        |`,
};

const SEARCH_NAMES = {
    today: '今日主题',
    hot: '热门主题',
    digest: '精华主题',
    1: '原创主题',
    2: '今日新作',
};

const DEFAULT_SEARCH_TYPE = 'today';

const EXCLUDE_TITLE = /兲朝浮世绘|微视野|微博谈|老斯基财经|\[图说\]|博海拾贝|韩漫|每日动图|論壇安全提示/;

async function handler(ctx) {
    const id = ctx.req.param('id');
    const type = String(Number.parseInt(ctx.req.param('type')) || -999);
    const isValidType = type !== '-999';
    const search = isValidType ? DEFAULT_SEARCH_TYPE : (ctx.req.param('search') ?? DEFAULT_SEARCH_TYPE);

    const url = new URL(`thread0806.php?fid=${id}&search=${search}`, baseUrl);
    isValidType && url.searchParams.set('type', type);

    const { data: res } = await got(url);
    const $ = load(res);
    const candidates = $('#ajaxtable > tbody:nth-child(2) .tr3')
        .not('.tr2.tac')
        .toArray()
        .flatMap((item): DataItem[] => {
            const element = $(item);

            const tal = element.find('.tal');
            const catalog = tal
                .contents()
                .filter((_, node) => node.type === 'text')
                .text()
                .trim();
            const a = tal.find('h3 a');
            const href = a.attr('href');
            if (!href) {
                return [];
            }
            const td3 = element.find('td:nth-child(3)');
            const timestamp = td3.find('span[data-timestamp]').attr('data-timestamp');

            return [
                {
                    title: `${catalog} ${a.text()}`,
                    link: new URL(href, baseUrl).href,
                    author: td3.find('a').text(),
                    pubDate: parseTimestamp(timestamp),
                },
            ];
        })
        .filter((item) => item.title?.trim());
    const list = candidates.filter((item) => !EXCLUDE_TITLE.test(item.title));

    const out = await pMap(
        list.slice(0, getRouteLimit(ctx)),
        async (item) => {
            const detail = await cache.tryGet(`${item.link}:body:v4`, async () => {
                const { data: response } = await got(item.link);

                const $detail = load(response);
                const timestamp = $detail('div.tipad span[data-timestamp]').first().attr('data-timestamp');
                return { description: parseContent($detail), pubDate: parseTimestamp(timestamp) };
            });
            return { ...item, description: detail.description, pubDate: item.pubDate ?? detail.pubDate };
        },
        { concurrency: 3 }
    );

    return {
        title: (isValidType ? `[${$('.t .fn b').text()}] ` : '') + (search ? `[${SEARCH_NAMES[search]}] ` : '') + $('head title').text(),
        link: url.href,
        item: out,
        allowEmpty: candidates.length > 0 && list.length === 0,
    };
}
