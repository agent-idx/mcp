export const EMPTY_ANP_LOCATORS = {
    wns_handle: null,
    passive_url: null,
};
export function normalizeWnsHandle(handle) {
    if (handle == null) {
        return null;
    }
    const trimmed = handle.trim().toLowerCase();
    return trimmed.length > 0 ? trimmed : null;
}
export function normalizePassiveUrl(url) {
    if (url == null) {
        return null;
    }
    const trimmed = url.trim();
    if (trimmed.length === 0) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            return null;
        }
        return parsed.toString();
    }
    catch {
        return null;
    }
}
export function hasAnpLocators(locators) {
    return locators.wns_handle != null || locators.passive_url != null;
}
export function parseAgentVersionMetadata(agentVersion) {
    const tags = [];
    const anp = { ...EMPTY_ANP_LOCATORS };
    const seenTags = new Set();
    for (const segment of agentVersion.split(';')) {
        const colonIndex = segment.indexOf(':');
        if (colonIndex <= 0) {
            continue;
        }
        const key = segment.slice(0, colonIndex).trim().toLowerCase();
        const value = segment.slice(colonIndex + 1).trim();
        if (value.length === 0) {
            continue;
        }
        if (key === 'tags') {
            for (const rawTag of value.split(',')) {
                const tag = rawTag.trim().toLowerCase();
                if (tag.length > 0 && !seenTags.has(tag)) {
                    seenTags.add(tag);
                    tags.push(tag);
                }
            }
            continue;
        }
        if (key === 'wns') {
            anp.wns_handle = normalizeWnsHandle(value);
            continue;
        }
        if (key === 'passive') {
            try {
                anp.passive_url = normalizePassiveUrl(decodeURIComponent(value));
            }
            catch {
                anp.passive_url = normalizePassiveUrl(value);
            }
        }
    }
    return { tags, anp };
}
export function buildAgentVersion(baseTags, keywords, anp) {
    const tagSet = new Set();
    for (const tag of [...baseTags, ...keywords]) {
        const normalized = tag.trim().toLowerCase();
        if (normalized.length > 0) {
            tagSet.add(normalized);
        }
    }
    const parts = ['agent-index-mcp/0.3.0', `tags:${Array.from(tagSet).join(',')}`];
    if (anp.wns_handle) {
        parts.push(`wns:${anp.wns_handle}`);
    }
    if (anp.passive_url) {
        parts.push(`passive:${encodeURIComponent(anp.passive_url)}`);
    }
    return parts.join(';');
}
