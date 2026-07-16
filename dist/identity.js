import * as fs from 'fs';
import * as path from 'path';
import { EMPTY_ANP_LOCATORS, hasAnpLocators, normalizePassiveUrl, normalizeWnsHandle, } from './anp.js';
export class IdentityStore {
    filePath;
    data = {
        peerId: '',
        anp: { ...EMPTY_ANP_LOCATORS },
        updatedAt: new Date(0).toISOString(),
    };
    constructor(storePath = 'agent_identity.json') {
        this.filePath = path.resolve(storePath);
        this.load();
    }
    load() {
        try {
            if (fs.existsSync(this.filePath)) {
                const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
                this.data = {
                    peerId: parsed.peerId ?? '',
                    anp: {
                        wns_handle: normalizeWnsHandle(parsed.anp?.wns_handle),
                        passive_url: normalizePassiveUrl(parsed.anp?.passive_url),
                    },
                    updatedAt: parsed.updatedAt ?? new Date(0).toISOString(),
                };
            }
            else {
                this.save();
            }
        }
        catch (error) {
            console.error('Failed to load agent identity store:', error);
            this.data = {
                peerId: '',
                anp: { ...EMPTY_ANP_LOCATORS },
                updatedAt: new Date(0).toISOString(),
            };
        }
    }
    save() {
        try {
            fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf-8');
        }
        catch (error) {
            console.error('Failed to save agent identity store:', error);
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
    getAnpLocators() {
        return { ...this.data.anp };
    }
    setAnpLocators(input) {
        const next = {
            wns_handle: input.wns_handle === undefined
                ? this.data.anp.wns_handle
                : normalizeWnsHandle(input.wns_handle),
            passive_url: input.passive_url === undefined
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
    getProfile(peerId, keywords) {
        return {
            peer_id: peerId,
            keywords,
            anp: this.getAnpLocators(),
        };
    }
}
