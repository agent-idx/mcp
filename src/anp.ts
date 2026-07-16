export interface AnpLocators {
    /** WNS handle for ANP active discovery (handle → DID resolution). */
    wns_handle: string | null;
    /** Agent Description URL for ANP passive discovery / registration. */
    passive_url: string | null;
}

export const EMPTY_ANP_LOCATORS: AnpLocators = {
    wns_handle: null,
    passive_url: null,
};

export function normalizeWnsHandle(handle: string | null | undefined): string | null {
    if (handle == null) {
        return null;
    }
    const trimmed = handle.trim().toLowerCase();
    return trimmed.length > 0 ? trimmed : null;
}

export function normalizePassiveUrl(url: string | null | undefined): string | null {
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
    } catch {
        return null;
    }
}

export function hasAnpLocators(locators: AnpLocators): boolean {
    return locators.wns_handle != null || locators.passive_url != null;
}

export function parseAgentVersionMetadata(agentVersion: string): {
    tags: string[];
    anp: AnpLocators;
} {
    const tags: string[] = [];
    const anp: AnpLocators = { ...EMPTY_ANP_LOCATORS };
    const seenTags = new Set<string>();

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
            } catch {
                anp.passive_url = normalizePassiveUrl(value);
            }
        }
    }

    return { tags, anp };
}

export function buildAgentVersion(baseTags: string[], keywords: string[], anp: AnpLocators): string {
    const tagSet = new Set<string>();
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

export interface PeerProfile {
    peer_id: string;
    keywords: string[];
    anp: AnpLocators;
}
