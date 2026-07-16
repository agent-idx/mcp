import * as fs from 'fs';
import * as path from 'path';
export class IndexDb {
    filePath;
    records = [];
    constructor(dbPath = 'index_store.json') {
        this.filePath = path.resolve(dbPath);
        this.load();
    }
    load() {
        try {
            if (fs.existsSync(this.filePath)) {
                const data = fs.readFileSync(this.filePath, 'utf-8');
                const parsed = JSON.parse(data);
                this.records = parsed
                    .filter((record) => record.url && record.title && record.summary)
                    .map((record) => ({
                    url: record.url,
                    title: record.title,
                    summary: record.summary,
                    keywords: Array.isArray(record.keywords)
                        ? record.keywords.map((k) => k.trim().toLowerCase()).filter(Boolean)
                        : [],
                    crawled_at: record.crawled_at ?? new Date(0).toISOString(),
                    author_peer_id: record.author_peer_id ?? '',
                }));
            }
            else {
                this.records = [];
                this.save();
            }
        }
        catch (error) {
            console.error('Failed to load local DB:', error);
            this.records = [];
        }
    }
    save() {
        try {
            fs.writeFileSync(this.filePath, JSON.stringify(this.records, null, 2), 'utf-8');
        }
        catch (error) {
            console.error('Failed to save local DB:', error);
        }
    }
    insertRecord(record) {
        this.records = this.records.filter((r) => r.url !== record.url);
        this.records.push(record);
        this.save();
    }
    getRecords() {
        return this.records;
    }
    searchRecords(query) {
        const normalizedQuery = query.trim().toLowerCase();
        if (normalizedQuery.length === 0) {
            return [...this.records];
        }
        const terms = normalizedQuery
            .replace(/[^a-z0-9\s]/g, ' ')
            .split(/\s+/)
            .filter((term) => term.length > 0);
        return this.records.filter((record) => {
            const haystack = [
                record.title,
                record.summary,
                record.url,
                ...record.keywords,
            ]
                .join(' ')
                .toLowerCase();
            return terms.every((term) => haystack.includes(term));
        });
    }
}
