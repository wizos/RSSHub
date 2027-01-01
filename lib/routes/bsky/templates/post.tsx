import { renderToString } from 'hono/jsx/dom/server';

import { parseDate } from '@/utils/time';

type Feature = { $type: string; uri?: string; did?: string; tag?: string };
type Facet = { index: { byteStart: number; byteEnd: number }; features: Feature[] };
type MediaBlob = { ref?: { $link?: string }; mimeType?: string };
type RecordMedia = { images?: Array<{ image: MediaBlob }>; video?: MediaBlob };
type RecordBody = { text?: string; createdAt?: string; facets?: Facet[]; embed?: RecordMedia & { media?: RecordMedia } };
type Author = { did?: string; handle: string; displayName?: string };
type Post = { uri: string; author: Author; record: RecordBody; embed?: Embed };
type Missing = { uri: string; $type: string };
type Reply = { root?: Post | Missing; parent?: Post | Missing };
type Quote = Missing & { author?: Author; value?: RecordBody; embeds?: Embed[] };
type Embed = {
    $type: string;
    images?: Array<{ fullsize: string; alt?: string }>;
    external?: { uri: string; title?: string; description?: string; thumb?: string };
    thumbnail?: string;
    playlist?: string;
    record?: Quote | { record: Quote };
    media?: Embed;
};

function normalizeDid(text: string) {
    // Keep query strings and unrelated URLs intact, including signed media links.
    return text.replaceAll(/\bhttps?:\/\/(?:bsky\.app\/profile|video\.bsky\.app\/watch|cdn\.bsky\.app\/img\/[\w-]+\/plain)\/did(?:%3a|:)[a-z0-9]+(?:%3a|:)/gi, (prefix) => prefix.replaceAll(/%3a/gi, ':'));
}

function webUrl(url?: string) {
    return url && /^https?:\/\//i.test(url) && URL.canParse(url) ? normalizeDid(url) : undefined;
}

function facetLink(feature: Feature) {
    switch (feature.$type) {
        case 'app.bsky.richtext.facet#link':
            return webUrl(feature.uri);
        case 'app.bsky.richtext.facet#mention':
            return feature.did && `https://bsky.app/profile/${encodeURIComponent(feature.did).replaceAll('%3A', ':')}`;
        case 'app.bsky.richtext.facet#tag':
            return feature.tag && `https://bsky.app/hashtag/${encodeURIComponent(feature.tag)}`;
        default:
            return;
    }
}

function lines(text: string) {
    return text.split('\n').map((line, i) => (
        <>
            {i > 0 && <br />}
            {normalizeDid(line)}
        </>
    ));
}

function richText({ text = '', facets }: RecordBody) {
    if (!facets?.length) {
        return lines(text);
    }
    // Facet offsets are UTF-8 bytes, not JavaScript string indices.
    const bytes = Buffer.from(text);
    const parts: ReturnType<typeof lines> = [];
    let cursor = 0;
    const sorted = facets.toSorted((a, b) => a.index.byteStart - b.index.byteStart);
    for (const { index, features } of sorted) {
        const { byteStart: start, byteEnd: end } = index;
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < cursor || end <= start || end > bytes.length || (bytes[start] & 192) === 128 || (end < bytes.length && (bytes[end] & 192) === 128)) {
            continue;
        }
        const href = features.map((value) => facetLink(value)).find(Boolean);
        if (!href) {
            continue;
        }
        parts.push(...lines(bytes.toString('utf8', cursor, start)), <a href={href}>{lines(bytes.toString('utf8', start, end))}</a>);
        cursor = end;
    }
    return [...parts, ...lines(bytes.toString('utf8', cursor))];
}

function blobUrl(did?: string, blob?: MediaBlob) {
    const cid = blob?.ref?.$link;
    if (!did?.startsWith('did:') || !cid) {
        return;
    }
    return `https://bsky.social/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(did).replaceAll('%3A', ':')}&cid=${encodeURIComponent(cid)}`;
}

function media(embed: Embed, body: RecordBody, did?: string) {
    // The record owns the original blobs; the view provides CDN fallbacks.
    const original = body.embed?.media ?? body.embed;
    switch (embed.$type) {
        case 'app.bsky.embed.recordWithMedia#view':
            return embed.media && media(embed.media, body, did);
        case 'app.bsky.embed.images#view':
            return embed.images?.map((image, index) => (
                <span>
                    <img src={blobUrl(did, original?.images?.[index]?.image) ?? webUrl(image.fullsize)} alt={image.alt ?? ''} />
                    <br />
                </span>
            ));
        case 'app.bsky.embed.video#view': {
            const video = original?.video;
            const src = blobUrl(did, video);
            const playlist = webUrl(embed.playlist);
            return (
                <video controls poster={webUrl(embed.thumbnail)} style="max-width: 100%; height: auto;" preload="metadata">
                    {src && <source src={src} type={video?.mimeType} />}
                    {playlist && <source src={playlist} type="application/x-mpegURL" />}
                    Your browser does not support HTML5 video playback.
                </video>
            );
        }
        case 'app.bsky.embed.external#view': {
            const card = embed.external;
            return (
                card && (
                    <a href={webUrl(card.uri)}>
                        {webUrl(card.thumb) && <img src={webUrl(card.thumb)} alt="" />}
                        <b>{normalizeDid(card.title || card.uri)}</b>
                        <br />
                        {card.description && normalizeDid(card.description)}
                    </a>
                )
            );
        }
        default:
            return;
    }
}

type Related = { uri: string; author?: Author; body?: RecordBody; embeds: Embed[]; unavailable?: string };

function relatedPosts(post: Post, reply?: Reply, repost = false) {
    const related = new Map<string, Related>();
    const pending: Related[] = [];
    for (const entry of [reply?.root, reply?.parent]) {
        if (entry) {
            pending.push('record' in entry ? { uri: entry.uri, author: entry.author, body: entry.record, embeds: entry.embed ? [entry.embed] : [] } : { uri: entry.uri, unavailable: entry.$type, embeds: [] });
        }
    }
    pending.push({ uri: post.uri, author: post.author, body: post.record, embeds: post.embed ? [post.embed] : [] });
    while (pending.length > 0) {
        const item = pending.shift()!;
        const previous = related.get(item.uri);
        if (previous && (previous.body || !item.body)) {
            continue;
        }
        related.set(item.uri, item);
        for (const embed of item.embeds) {
            const quote = embed.record && ('record' in embed.record ? embed.record.record : embed.record);
            if (quote?.uri?.includes('/app.bsky.feed.post/')) {
                pending.push({ uri: quote.uri, author: quote.author, body: quote.value, embeds: quote.embeds ?? [], unavailable: quote.$type });
            }
        }
    }
    if (!repost) {
        related.delete(post.uri);
    }
    return related
        .values()
        .toArray()
        .map((item) => ({ ...item, date: item.body?.createdAt ? parseDate(item.body.createdAt) : undefined }))
        .toSorted((a, b) => (a.date?.epochMilliseconds ?? 0) - (b.date?.epochMilliseconds ?? 0));
}

function contextBlock(item: ReturnType<typeof relatedPosts>[number]) {
    const { uri, author, body, embeds, unavailable, date } = item;
    const profile = `https://bsky.app/profile/${author?.handle || uri.split('/', 3)[2]}`;
    const link = `${profile}/post/${uri.split('/').pop()}`;
    return (
        <details open>
            <summary>
                {author && (
                    <>
                        <a href={profile}>{author.displayName?.trim() ? `${author.displayName} @${author.handle}` : `@${author.handle}`}</a>
                        {' | '}
                    </>
                )}
                <a href={link}>{date ? <time dateTime={body?.createdAt}>{date.toString().slice(0, 16).replace('T', ' ')} UTC</time> : '原帖'}</a>
            </summary>
            {body ? (
                <>
                    <p>{richText(body)}</p>
                    {embeds.map((value) => media(value, body, author?.did))}
                </>
            ) : unavailable?.includes('Blocked') ? (
                '该帖子已被屏蔽。'
            ) : (
                '该帖子已删除或暂时无法查看。'
            )}
        </details>
    );
}

export function renderPost(post: Post, reply?: Reply, repost = false) {
    return renderToString(
        <>
            {!repost && (
                <>
                    {post.record.text && <p>{richText(post.record)}</p>}
                    {post.embed && media(post.embed, post.record, post.author.did)}
                </>
            )}
            {relatedPosts(post, reply, repost).map((value) => contextBlock(value))}
        </>
    );
}
