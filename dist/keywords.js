import * as fs from 'fs';
import * as path from 'path';
export function normalizeKeywords(keywords) {
    const seen = new Set();
    const result = [];
    for (const raw of keywords) {
        const keyword = raw.trim().toLowerCase();
        if (keyword.length === 0 || seen.has(keyword)) {
            continue;
        }
        seen.add(keyword);
        result.push(keyword);
    }
    return result;
}
export class KeywordStore {
    filePath;
    data = {
        peerId: '',
        keywords: [],
        updatedAt: new Date(0).toISOString(),
    };
    constructor(storePath = 'keywords.json') {
        this.filePath = path.resolve(storePath);
        this.load();
    }
    load() {
        try {
            if (fs.existsSync(this.filePath)) {
                const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
                this.data = {
                    peerId: parsed.peerId ?? '',
                    keywords: normalizeKeywords(parsed.keywords ?? []),
                    updatedAt: parsed.updatedAt ?? new Date(0).toISOString(),
                };
            }
            else {
                this.save();
            }
        }
        catch (error) {
            console.error('Failed to load keyword store:', error);
            this.data = {
                peerId: '',
                keywords: [],
                updatedAt: new Date(0).toISOString(),
            };
        }
    }
    save() {
        try {
            fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf-8');
        }
        catch (error) {
            console.error('Failed to save keyword store:', error);
        }
    }
    setPeerId(peerId) {
        if (this.data.peerId !== peerId) {
            this.data.peerId = peerId;
            this.data.updatedAt = new Date().toISOString();
            this.save();
        }
    }
    getPeerId() {
        return this.data.peerId;
    }
    getKeywords() {
        return [...this.data.keywords];
    }
    addKeywords(keywords) {
        const merged = normalizeKeywords([...this.data.keywords, ...keywords]);
        this.data.keywords = merged;
        this.data.updatedAt = new Date().toISOString();
        this.save();
        return merged;
    }
    removeKeywords(keywords) {
        const remove = new Set(normalizeKeywords(keywords));
        this.data.keywords = this.data.keywords.filter((keyword) => !remove.has(keyword));
        this.data.updatedAt = new Date().toISOString();
        this.save();
        return [...this.data.keywords];
    }
    setKeywords(keywords) {
        this.data.keywords = normalizeKeywords(keywords);
        this.data.updatedAt = new Date().toISOString();
        this.save();
        return [...this.data.keywords];
    }
}
