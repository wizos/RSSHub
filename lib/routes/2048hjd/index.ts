import InvalidParameterError from '@/errors/types/invalid-parameter';
import { getForum } from '@/routes/2048/index';
import type { Route } from '@/types';
import { getRouteLimit } from '@/utils/route-limit';

export const route: Route = {
    path: '/:fid/:type?',
    radar: [{ source: ['hjd2048.com/2048/thread.php?fid=:fid', 'hjd2048.com/2048/thread.php?fid-:fid.html'] }],
    categories: ['bbs'],
    example: '/2048hjd/135',
    parameters: { fid: '板块数字 ID', type: '可选的订阅标题标签' },
    features: { requireConfig: false, requirePuppeteer: false, antiCrawler: true, supportBT: true, supportPodcast: false, supportScihub: false, nsfw: true },
    name: '板块',
    maintainers: ['wizos'],
    handler(ctx) {
        const fid = ctx.req.param('fid') ?? '';
        if (!/^\d+$/.test(fid)) {
            throw new InvalidParameterError('Expected a numeric forum ID.');
        }
        return getForum(fid, { limit: getRouteLimit(ctx, 30), label: ctx.req.param('type') });
    },
};
