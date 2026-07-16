import * as fs from 'fs';
import * as path from 'path';

export interface KeywordStoreData {
    peerId: string;
    keywords: string[];
    updatedAt: string;
}

export function normalizeKeywords(keywords: string[]): string[] {
    const seen = new Set<string>();
    const result: string[] = [];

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
    private filePath: string;
    private data: KeywordStoreData = {
        peerId: '',
        keywords: [],
        updatedAt: new Date(0).toISOString(),
    };

    constructor(storePath: string = 'keywords.json') {
        this.filePath = path.resolve(storePath);
        this.load();
    }

    private load(): void {
        try {
            if (fs.existsSync(this.filePath)) {
                const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as KeywordStoreData;
                this.data = {
                    peerId: parsed.peerId ?? '',
                    keywords: normalizeKeywords(parsed.keywords ?? []),
                    updatedAt: parsed.updatedAt ?? new Date(0).toISOString(),
                };
            } else {
                this.save();
            }
        } catch (error) {
            console.error('Failed to load keyword store:', error);
            this.data = {
                peerId: '',
                keywords: [],
                updatedAt: new Date(0).toISOString(),
            };
        }
    }

    private save(): void {
        try {
            fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf-8');
        } catch (error) {
            console.error('Failed to save keyword store:', error);
        }
    }

    public setPeerId(peerId: string): void {
        if (this.data.peerId !== peerId) {
            this.data.peerId = peerId;
            this.data.updatedAt = new Date().toISOString();
            this.save();
        }
    }

    public getPeerId(): string {
        return this.data.peerId;
    }

    public getKeywords(): string[] {
        return [...this.data.keywords];
    }

    public addKeywords(keywords: string[]): string[] {
        const merged = normalizeKeywords([...this.data.keywords, ...keywords]);
        this.data.keywords = merged;
        this.data.updatedAt = new Date().toISOString();
        this.save();
        return merged;
    }

    public removeKeywords(keywords: string[]): string[] {
        const remove = new Set(normalizeKeywords(keywords));
        this.data.keywords = this.data.keywords.filter((keyword) => !remove.has(keyword));
        this.data.updatedAt = new Date().toISOString();
        this.save();
        return [...this.data.keywords];
    }

    public setKeywords(keywords: string[]): string[] {
        this.data.keywords = normalizeKeywords(keywords);
        this.data.updatedAt = new Date().toISOString();
        this.save();
        return [...this.data.keywords];
    }
}
