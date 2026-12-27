import type { CheerioAPI } from 'cheerio';

function decode(hex: string) {
    if (!/^(?:[a-f\d]{2}){2,}$/i.test(hex)) {
        return;
    }
    const [key, ...bytes] = Buffer.from(hex, 'hex');
    return Buffer.from(bytes.map((byte) => byte ^ key)).toString('utf8');
}

export default function decodeEmails($: CheerioAPI) {
    const prefix = '/cdn-cgi/l/email-protection#';
    $('a[href^="/cdn-cgi/l/email-protection#"]').each((_, element) => {
        const email = decode(element.attribs.href.slice(prefix.length));
        if (email) {
            $(element).attr('href', `mailto:${email}`);
        }
    });
    $('[data-cfemail]').each((_, element) => {
        const email = decode(element.attribs['data-cfemail']);
        if (email) {
            $(element).text(email).removeAttr('data-cfemail');
        }
    });
}
