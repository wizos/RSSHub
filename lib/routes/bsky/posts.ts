import querystring from 'node:querystring';

import type { Route } from '@/types';
import { ViewType } from '@/types';
import { parseDate } from '@/utils/time';

import { renderPost } from './templates/post';
import { getAuthorFeed, getProfile, resolveHandle } from './utils';

export const route: Route = {
    path: '/profile/:handle/:routeParams?',
    categories: ['social-media'],
    view: ViewType.SocialMedia,
    example: '/bsky/profile/bsky.app',
    parameters: {
        handle: 'User handle, can be found in URL',
        routeParams: 'Content filter',
    },
    features: {
        requireConfig: false,
        requirePuppeteer: false,
        antiCrawler: false,
        supportBT: false,
        supportPodcast: false,
        supportScihub: false,
    },
    radar: [
        {
            source: ['bsky.app/profile/:handle'],
        },
    ],
    name: 'Post',
    maintainers: ['TonyRL'],
    handler,
    description: `| Filter Value             | Description                                 |
| ------------------------ | ------------------------------------------- |
| posts_with_replies       | Includes Posts, Replies, and Reposts        |
| posts_no_replies         | Includes Posts and Reposts, without Replies |
| posts_with_media         | Shows only Posts containing media           |
| posts_and_author_threads | Posts, reposts and author threads           |

Default value for filter is \`posts_and_author_threads\` if not specified.

Reposts use the repost URI as their GUID and link to the original post.

Example:

- \`/bsky/profile/bsky.app/filter=posts_with_replies\``,
};

async function handler(ctx) {
    const handle = ctx.req.param('handle');
    const routeParams = querystring.parse(ctx.req.param('routeParams'));
    const filter = routeParams.filter || 'posts_and_author_threads';

    const DID = await resolveHandle(handle);
    const profile = await getProfile(DID);
    const authorFeed = await getAuthorFeed(DID, filter);

    const items = authorFeed.feed.map(({ post, reason, reply }) => {
        const repost = reason?.$type === 'app.bsky.feed.defs#reasonRepost' ? reason : undefined;
        const author = repost ? (repost.by ?? profile) : post.author;
        const link = `https://bsky.app/profile/${post.author.handle}/post/${post.uri.split('/').pop()}`;
        return {
            title: post.record.text,
            description: renderPost(post, reply, Boolean(repost)),
            author: author.displayName?.trim() || author.handle,
            pubDate: parseDate(repost?.indexedAt ?? post.record.createdAt),
            link,
            guid: repost?.uri,
            upvotes: post.likeCount,
            comments: post.replyCount,
        };
    });

    ctx.set('json', {
        DID,
        profile,
        authorFeed,
    });

    return {
        title: profile.displayName?.trim() ? profile.displayName : (profile.handle || handle).replace(/\.bsky\.social$/i, ''),
        description: profile.description?.replaceAll('\n', ' '),
        link: `https://bsky.app/profile/${profile.handle}`,
        image: profile.avatar,
        icon: profile.avatar,
        logo: profile.avatar,
        item: items,
        allowEmpty: true,
    };
}
