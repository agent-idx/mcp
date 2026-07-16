import * as fs from 'fs';
import * as path from 'path';

export interface IndexRecord {
    url: string;
    title: string;
    summary: string;
    keywords: string[];
    crawled_at: string;
    author_peer_id: string;
}

export class IndexDb {
    private filePath: string;
    private records: IndexRecord[] = [];

    constructor(dbPath: string = 'index_store.json') {
        this.filePath = path.resolve(dbPath);
        this.load();
    }

    private load(): void {
        try {
            if (fs.existsSync(this.filePath)) {
                const data = fs.readFileSync(this.filePath, 'utf-8');
                const parsed = JSON.parse(data) as Array<Partial<IndexRecord>>;
                this.records = parsed
                    .filter((record) => record.url && record.title && record.summary)
                    .map((record) => ({
                        url: record.url!,
                        title: record.title!,
                        summary: record.summary!,
                        keywords: Array.isArray(record.keywords)
                            ? record.keywords.map((k) => k.trim().toLowerCase()).filter(Boolean)
                            : [],
                        crawled_at: record.crawled_at ?? new Date(0).toISOString(),
                        author_peer_id: record.author_peer_id ?? '',
                    }));
            } else {
                this.records = [];
                this.save();
            }
        } catch (error) {
            console.error('Failed to load local DB:', error);
            this.records = [];
        }
    }

    private save(): void {
        try {
            fs.writeFileSync(this.filePath, JSON.stringify(this.records, null, 2), 'utf-8');
        } catch (error) {
            console.error('Failed to save local DB:', error);
        }
    }

    public insertRecord(record: IndexRecord): void {
        this.records = this.records.filter((r) => r.url !== record.url);
        this.records.push(record);
        this.save();
    }

    public getRecords(): IndexRecord[] {
        return this.records;
    }

    public searchRecords(query: string): IndexRecord[] {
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
