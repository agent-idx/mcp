import * as fs from 'fs';
import * as path from 'path';
import {
    AnpLocators,
    EMPTY_ANP_LOCATORS,
    hasAnpLocators,
    normalizePassiveUrl,
    normalizeWnsHandle,
} from './anp.js';

export interface AgentIdentityData {
    peerId: string;
    anp: AnpLocators;
    updatedAt: string;
}

export class IdentityStore {
    private filePath: string;
    private data: AgentIdentityData = {
        peerId: '',
        anp: { ...EMPTY_ANP_LOCATORS },
        updatedAt: new Date(0).toISOString(),
    };

    constructor(storePath: string = 'agent_identity.json') {
        this.filePath = path.resolve(storePath);
        this.load();
    }

    private load(): void {
        try {
            if (fs.existsSync(this.filePath)) {
                const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<AgentIdentityData>;
                this.data = {
                    peerId: parsed.peerId ?? '',
                    anp: {
                        wns_handle: normalizeWnsHandle(parsed.anp?.wns_handle),
                        passive_url: normalizePassiveUrl(parsed.anp?.passive_url),
                    },
                    updatedAt: parsed.updatedAt ?? new Date(0).toISOString(),
                };
            } else {
                this.save();
            }
        } catch (error) {
            console.error('Failed to load agent identity store:', error);
            this.data = {
                peerId: '',
                anp: { ...EMPTY_ANP_LOCATORS },
                updatedAt: new Date(0).toISOString(),
            };
        }
    }

    private save(): void {
        try {
            fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf-8');
        } catch (error) {
            console.error('Failed to save agent identity store:', error);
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

    public getAnpLocators(): AnpLocators {
        return { ...this.data.anp };
    }

    public setAnpLocators(input: {
        wns_handle?: string | null;
        passive_url?: string | null;
    }): AnpLocators {
        const next: AnpLocators = {
            wns_handle:
                input.wns_handle === undefined
                    ? this.data.anp.wns_handle
                    : normalizeWnsHandle(input.wns_handle),
            passive_url:
                input.passive_url === undefined
                    ? this.data.anp.passive_url
                    : normalizePassiveUrl(input.passive_url),
        };

        if (!hasAnpLocators(next)) {
            throw new Error('At least one ANP locator is required: wns_handle or passive_url');
        }

        this.data.anp = next;
        this.data.updatedAt = new Date().toISOString();
        this.save();
        return this.getAnpLocators();
    }

    public getProfile(peerId: string, keywords: string[]): {
        peer_id: string;
        keywords: string[];
        anp: AnpLocators;
    } {
        return {
            peer_id: peerId,
            keywords,
            anp: this.getAnpLocators(),
        };
    }
}
