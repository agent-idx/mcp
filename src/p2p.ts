import { createLibp2p } from 'libp2p';
import { tcp } from '@libp2p/tcp';
import { noise } from '@libp2p/noise';
import { yamux } from '@libp2p/yamux';
import { kadDHT, passthroughMapper } from '@libp2p/kad-dht';
import { identify, identifyPush } from '@libp2p/identify';
import { ping } from '@libp2p/ping';
import { circuitRelayTransport } from '@libp2p/circuit-relay-v2';
import { dcutr } from '@libp2p/dcutr';
import { autoNAT } from '@libp2p/autonat';
import { multiaddr } from '@multiformats/multiaddr';
import { CID } from 'multiformats/cid';
import { sha256 } from 'multiformats/hashes/sha2';
import { peerIdFromString } from '@libp2p/peer-id';
import type { PeerId } from '@libp2p/interface';
import { IndexDb, IndexRecord } from './db.js';
import { KeywordStore, normalizeKeywords } from './keywords.js';
import { IdentityStore } from './identity.js';
import {
    AnpLocators,
    PeerProfile,
    buildAgentVersion,
    hasAnpLocators,
} from './anp.js';
import { readStreamText, writeStreamText, writeStreamTextAndReadResponse } from './stream-utils.js';

const BASE_TAGS = ['mcp', 'p2p'];
export const PROFILE_PROTOCOL = '/agent-index/profile/1.0.0';
export const QUERY_PROTOCOL = '/agent-index/query/1.0.0';
const DCUTR_UPGRADE_TIMEOUT_MS = 30_000;
const DHT_PROVIDE_TIMEOUT_MS = 3_000;
const DHT_QUERY_TIMEOUT_MS = 3_000;
const REGISTRY_PUSH_SETTLE_MS = 3_000;
const IDENTIFY_PUSH_DEBOUNCE_MS = 1_000;
const REGISTRY_CONFIRM_TIMEOUT_MS = 30_000;
const REGISTRY_CONFIRM_RETRY_MS = 2_000;
const HEARTBEAT_INTERVAL_MS = 30_000;
const QUERY_PEER_TIMEOUT_MS = 20_000;

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export class P2pNode {
    private node: any = null;
    private db: IndexDb;
    private keywordStore: KeywordStore;
    private identityStore: IdentityStore;
    private bootstrapAddr: string;
    private relayAddr: string | null;
    private heartbeatTimer: NodeJS.Timeout | null = null;
    private agentVersion = '';

    constructor(
        bootstrapAddr: string,
        db: IndexDb,
        keywordStore: KeywordStore,
        identityStore: IdentityStore,
        relayAddr?: string
    ) {
        this.bootstrapAddr = bootstrapAddr;
        this.relayAddr = relayAddr ?? null;
        this.db = db;
        this.keywordStore = keywordStore;
        this.identityStore = identityStore;
    }

    public async start(): Promise<void> {
        console.error('Starting local P2P Node...');

        const keywords = this.collectAdvertisedKeywords();
        this.agentVersion = buildAgentVersion(BASE_TAGS, keywords, this.identityStore.getAnpLocators());

        this.node = await createLibp2p({
            addresses: {
                listen: ['/ip4/0.0.0.0/tcp/0', '/p2p-circuit'],
            },
            transports: [tcp() as any, circuitRelayTransport() as any],
            connectionEncrypters: [noise() as any],
            streamMuxers: [yamux() as any],
            identify: {
                agentVersion: this.agentVersion,
                protocolVersion: 'ipfs/0.1.0',
            },
            nodeInfo: {
                name: 'agent-index-mcp',
                version: '0.4.0',
                userAgent: this.agentVersion,
            },
            services: {
                dht: kadDHT({
                    protocol: '/ipfs/kad/1.0.0',
                    clientMode: true,
                    peerInfoMapper: passthroughMapper,
                }) as any,
                identify: identify() as any,
                identifyPush: identifyPush() as any,
                ping: ping() as any,
                dcutr: dcutr() as any,
                autonat: autoNAT() as any,
            },
        } as any);

        const peerId = this.node.peerId.toString();
        console.error(`Local P2P Peer ID: ${peerId}`);
        this.keywordStore.setPeerId(peerId);
        this.identityStore.setPeerId(peerId);

        const protocolHandlerOptions = { runOnLimitedConnection: true };

        await this.node.handle(
            QUERY_PROTOCOL,
            async (stream: any) => {
                try {
                    const query = await readStreamText(stream, QUERY_PEER_TIMEOUT_MS);
                    console.error(`P2P Query received from peer: "${query}"`);
                    const results = this.db.searchRecords(query);
                    console.error(`P2P Query responding with ${results.length} record(s)`);
                    await writeStreamText(stream, JSON.stringify(results), QUERY_PEER_TIMEOUT_MS);
                } catch (err) {
                    console.error('Error handling incoming P2P query stream:', err);
                    try {
                        stream.abort(err instanceof Error ? err : new Error(String(err)));
                    } catch {
                        // ignore
                    }
                }
            },
            protocolHandlerOptions
        );

        await this.node.handle(
            PROFILE_PROTOCOL,
            async (stream: any) => {
                try {
                    const profile = this.identityStore.getProfile(peerId, this.collectAdvertisedKeywords());
                    await writeStreamText(stream, JSON.stringify(profile), QUERY_PEER_TIMEOUT_MS);
                } catch (err) {
                    console.error('Error handling incoming P2P profile stream:', err);
                    try {
                        stream.abort(err instanceof Error ? err : new Error(String(err)));
                    } catch {
                        // ignore
                    }
                }
            },
            protocolHandlerOptions
        );

        await this.connectToBootstrap();
        if (this.relayAddr) {
            await this.connectToRelay();
            await this.waitForRelayReservation();
        }

        void this.syncKeywordsToDht(keywords);
        this.startHeartbeat();
    }

    private async connectToBootstrap(): Promise<void> {
        try {
            const ma = multiaddr(this.bootstrapAddr);
            await this.node.dial(ma);
            console.error(`Connected to bootstrap node: ${this.bootstrapAddr}`);

            const bootstrapPeerIdStr = ma.getPeerId();
            if (bootstrapPeerIdStr) {
                const bootstrapPeerId = peerIdFromString(bootstrapPeerIdStr);
                await this.node.peerStore.merge(bootstrapPeerId, {
                    multiaddrs: [ma],
                });
                await this.node.services.dht.routingTable.add(bootstrapPeerId);
            }
        } catch (err) {
            console.error('Failed to dial bootstrap node:', err);
        }
    }

    private async connectToRelay(): Promise<void> {
        if (!this.relayAddr) {
            return;
        }

        try {
            const ma = multiaddr(this.relayAddr);
            await this.node.dial(ma);
            console.error(`Connected to relay peer: ${this.relayAddr}`);

            const relayPeerIdStr = ma.getPeerId();
            if (relayPeerIdStr) {
                const relayPeerId = peerIdFromString(relayPeerIdStr);
                await this.node.peerStore.merge(relayPeerId, {
                    multiaddrs: [ma],
                });
            }
        } catch (err) {
            console.error('Failed to dial relay peer:', err);
        }
    }

    private async waitForRelayReservation(timeoutMs = 20_000): Promise<void> {
        if (!this.relayAddr || !this.node) {
            return;
        }

        const relayPeerIdStr = multiaddr(this.relayAddr).getPeerId();
        if (!relayPeerIdStr) {
            return;
        }

        console.error('Waiting for circuit-relay reservation...');
        const deadline = Date.now() + timeoutMs;

        while (Date.now() < deadline) {
            try {
                const addrs = this.node
                    .getMultiaddrs()
                    .map((addr: { toString: () => string }) => addr.toString());
                const hasCircuit = addrs.some(
                    (addr: string) =>
                        addr.includes('/p2p-circuit/') && addr.includes(relayPeerIdStr)
                );
                if (hasCircuit) {
                    console.error('Circuit-relay reservation active');
                    return;
                }
            } catch {
                // multiaddrs may not be ready yet
            }
            await sleep(500);
        }

        console.warn(
            'Timed out waiting for circuit-relay reservation; NAT traversal may still work if reservation completes later'
        );
    }

    private collectAdvertisedKeywords(): string[] {
        const fromStore = this.keywordStore.getKeywords();
        const fromRecords = this.db
            .getRecords()
            .flatMap((record) => record.keywords);
        return normalizeKeywords([...fromStore, ...fromRecords]);
    }

    public async updateAdvertisedKeywords(confirmRegistry = false): Promise<string[]> {
        const keywords = this.collectAdvertisedKeywords();
        await this.pushIdentifyToBootstrap(keywords);
        if (confirmRegistry) {
            await this.confirmRegistryKeywords(keywords);
        }
        void this.syncKeywordsToDht(keywords);
        return keywords;
    }

    public async refreshAnpLocators(): Promise<AnpLocators> {
        const keywords = this.collectAdvertisedKeywords();
        await this.pushIdentifyToBootstrap(keywords);
        return this.identityStore.getAnpLocators();
    }

    private getBootstrapPeerId(): any | null {
        if (!this.node) {
            return null;
        }
        const bootstrapPeerIdStr = multiaddr(this.bootstrapAddr).getPeerId();
        if (!bootstrapPeerIdStr) {
            return null;
        }
        return peerIdFromString(bootstrapPeerIdStr);
    }

    private async applyLocalAgentVersion(agentVersion: string): Promise<void> {
        if (!this.node) {
            return;
        }

        this.agentVersion = agentVersion;
        if (this.node.nodeInfo) {
            this.node.nodeInfo.userAgent = agentVersion;
        }

        const identifyService = this.node.services?.identify;
        if (identifyService?.host) {
            identifyService.host.agentVersion = agentVersion;
        }

        await this.node.peerStore.merge(this.node.peerId, {
            metadata: {
                AgentVersion: new TextEncoder().encode(agentVersion),
            },
        });
    }

    private async reconnectBootstrap(): Promise<void> {
        if (!this.node) {
            return;
        }

        const bootstrapPeerId = this.getBootstrapPeerId();
        if (bootstrapPeerId == null) {
            return;
        }

        const connections = this.node.getConnections(bootstrapPeerId);
        await Promise.allSettled(
            connections.map((connection: { close: () => Promise<void> }) => connection.close())
        );
        await sleep(500);
        await this.node.dial(multiaddr(this.bootstrapAddr));
        await sleep(REGISTRY_PUSH_SETTLE_MS);
    }

    private async pushIdentifyToBootstrap(keywords: string[]): Promise<void> {
        if (!this.node) {
            return;
        }

        const agentVersion = buildAgentVersion(
            BASE_TAGS,
            keywords,
            this.identityStore.getAnpLocators()
        );
        await this.applyLocalAgentVersion(agentVersion);

        const identifyPushService = this.node.services?.identifyPush;
        if (typeof identifyPushService?.push === 'function') {
            try {
                await this.ensureBootstrapConnection();
                await identifyPushService.push();
                await sleep(IDENTIFY_PUSH_DEBOUNCE_MS);
            } catch (err) {
                console.warn('Identify push failed, reconnecting to routing peer:', err);
            }
        }

        await this.reconnectBootstrap();
    }

    private async fetchRegistryAgentTags(peerIdStr: string): Promise<string[]> {
        try {
            const response = await fetch(this.getBootstrapHealthUrl(), {
                cache: 'no-store',
                signal: AbortSignal.timeout(5_000),
            });
            if (!response.ok) {
                return [];
            }

            const data = (await response.json()) as {
                agents?: Array<{
                    peerId?: string;
                    id?: string;
                    tags?: string[];
                }>;
            };

            const agent = (data.agents ?? []).find(
                (entry) => (entry.peerId ?? entry.id) === peerIdStr
            );
            return (agent?.tags ?? []).map((tag) => tag.trim().toLowerCase()).filter(Boolean);
        } catch (err) {
            console.warn(`Failed to read registry tags for ${peerIdStr}:`, err);
            return [];
        }
    }

    public async confirmRegistryKeywords(
        keywords: string[],
        timeoutMs = REGISTRY_CONFIRM_TIMEOUT_MS
    ): Promise<void> {
        if (!this.node) {
            throw new Error('P2P node is not running');
        }

        const required = normalizeKeywords(keywords);
        if (required.length === 0) {
            return;
        }

        const peerIdStr = this.node.peerId.toString();
        const deadline = Date.now() + timeoutMs;
        let lastSeenTags: string[] = [];

        while (Date.now() < deadline) {
            await this.pushIdentifyToBootstrap(this.collectAdvertisedKeywords());
            lastSeenTags = await this.fetchRegistryAgentTags(peerIdStr);

            const missing = required.filter((keyword) => !lastSeenTags.includes(keyword));
            if (missing.length === 0) {
                console.error(
                    `Registry confirmed keywords for ${peerIdStr}: ${required.join(', ')}`
                );
                return;
            }

            console.error(
                `Waiting for registry keywords (${missing.join(', ')}) — currently: ${lastSeenTags.join(', ') || '(none)'}`
            );
            await sleep(REGISTRY_CONFIRM_RETRY_MS);
        }

        throw new Error(
            `Routing peer registry did not confirm keywords [${required.join(', ')}] within ${timeoutMs}ms (last tags: ${lastSeenTags.join(', ') || 'none'})`
        );
    }

    public async refreshIdentifyTags(keywords: string[]): Promise<void> {
        await this.pushIdentifyToBootstrap(keywords);
    }

    public async syncKeywordsToDht(keywords: string[]): Promise<void> {
        for (const keyword of normalizeKeywords(keywords)) {
            await this.publishKeyword(keyword);
        }
    }

    private startHeartbeat(): void {
        if (this.heartbeatTimer) {
            return;
        }

        this.heartbeatTimer = setInterval(() => {
            void this.heartbeat();
        }, HEARTBEAT_INTERVAL_MS);
    }

    private async heartbeat(): Promise<void> {
        if (!this.node) {
            return;
        }

        try {
            await this.ensureBootstrapConnection();
            const bootstrapPeerId = this.getBootstrapPeerId();
            if (bootstrapPeerId == null) {
                return;
            }

            const connections = this.node.getConnections(bootstrapPeerId);
            const hasOpen = connections.some((conn: { status?: string }) => conn.status === 'open');
            if (!hasOpen) {
                return;
            }

            const pingService = this.node.services?.ping;
            if (typeof pingService?.ping === 'function') {
                await pingService.ping(bootstrapPeerId);
            }
        } catch (err) {
            console.warn('Heartbeat check failed:', err);
        }
    }

    private async ensureBootstrapConnection(): Promise<void> {
        if (!this.node) {
            return;
        }

        const ma = multiaddr(this.bootstrapAddr);
        const bootstrapPeerIdStr = ma.getPeerId();
        if (!bootstrapPeerIdStr) {
            return;
        }

        const bootstrapPeerId = peerIdFromString(bootstrapPeerIdStr);
        const connections = this.node.getConnections(bootstrapPeerId);
        const hasOpen = connections.some((conn: { status?: string }) => conn.status === 'open');
        if (!hasOpen) {
            await this.node.dial(ma);
        }
    }

    public async refreshRegistryPresence(): Promise<void> {
        await this.confirmRegistryKeywords(this.collectAdvertisedKeywords());
    }

    public async publishKeyword(keyword: string): Promise<void> {
        if (!this.node) throw new Error('P2P node is not running');

        const normalized = keyword.trim().toLowerCase();
        if (normalized.length === 0) {
            return;
        }

        console.error(`Publishing DHT Provider record for keyword: "${normalized}"`);
        const keywordBytes = new TextEncoder().encode(normalized);
        const hash = await sha256.digest(keywordBytes);
        const key = CID.createV1(0x55, hash);

        try {
            const provideLoop = async (): Promise<void> => {
                for await (const _event of this.node.services.dht.provide(key)) {
                    // DHT query in progress
                }
            };
            await Promise.race([
                provideLoop(),
                sleep(DHT_PROVIDE_TIMEOUT_MS).then(() => {
                    throw new Error(`DHT provide timed out after ${DHT_PROVIDE_TIMEOUT_MS}ms`);
                }),
            ]);
            console.error(`Successfully published provider record for "${normalized}"`);
        } catch (err) {
            console.error(`Failed to publish provider record for "${normalized}":`, err);
        }
    }

    private getBootstrapHealthUrl(): string {
        const parts = this.bootstrapAddr.split('/');
        const ip4Index = parts.indexOf('ip4');
        const host = ip4Index >= 0 ? parts[ip4Index + 1] : '127.0.0.1';
        return `http://${host}:4002/health`;
    }

    private async findProvidersFromRegistry(keyword: string): Promise<string[]> {
        const normalized = keyword.trim().toLowerCase();
        const providersList: string[] = [];

        try {
            const response = await fetch(this.getBootstrapHealthUrl());
            if (!response.ok) {
                throw new Error(`bootstrap health returned ${response.status}`);
            }
            const data = (await response.json()) as {
                agents?: Array<{
                    peerId?: string;
                    id?: string;
                    tags?: string[];
                    multiaddrs?: string[];
                }>;
            };

            for (const agent of data.agents ?? []) {
                const tags = (agent.tags ?? []).map((tag) => tag.trim().toLowerCase());
                if (!tags.includes(normalized)) {
                    continue;
                }

                const peerIdStr = agent.peerId ?? agent.id;
                if (!peerIdStr || peerIdStr === this.node.peerId.toString()) {
                    continue;
                }

                if (!providersList.includes(peerIdStr)) {
                    providersList.push(peerIdStr);
                }

                const peerId = peerIdFromString(peerIdStr);
                const addrs = (agent.multiaddrs ?? []).map((addr) => multiaddr(addr));
                if (addrs.length > 0) {
                    await this.node.peerStore.merge(peerId, { multiaddrs: addrs });
                }
            }

            console.error(
                `Registry found ${providersList.length} provider(s) for "${normalized}":`,
                providersList
            );
        } catch (err) {
            console.error(`Registry search failed for "${normalized}":`, err);
        }

        return providersList;
    }

    private async findProvidersDht(keyword: string): Promise<string[]> {
        const normalized = keyword.trim().toLowerCase();
        const keywordBytes = new TextEncoder().encode(normalized);
        const hash = await sha256.digest(keywordBytes);
        const key = CID.createV1(0x55, hash);
        const providersList: string[] = [];

        const queryLoop = async (): Promise<void> => {
            for await (const event of this.node.services.dht.findProviders(key)) {
                if (event.name === 'PROVIDER') {
                    for (const prov of event.providers) {
                        const peerStr = prov.id.toString();
                        if (peerStr !== this.node.peerId.toString() && !providersList.includes(peerStr)) {
                            providersList.push(peerStr);
                            await this.node.peerStore.merge(prov.id, {
                                multiaddrs: prov.multiaddrs,
                            });
                        }
                    }
                }
            }
        };

        try {
            await Promise.race([
                queryLoop(),
                sleep(DHT_QUERY_TIMEOUT_MS).then(() => {
                    throw new Error(`DHT findProviders timed out after ${DHT_QUERY_TIMEOUT_MS}ms`);
                }),
            ]);
        } catch (err) {
            console.error(`DHT search failed for "${normalized}":`, err);
        }

        return providersList;
    }

    public async findProviders(keyword: string): Promise<string[]> {
        if (!this.node) throw new Error('P2P node is not running');

        const normalized = keyword.trim().toLowerCase();
        console.error(`Searching for providers of keyword: "${normalized}"`);

        const registryProviders = await this.findProvidersFromRegistry(normalized);
        if (registryProviders.length > 0) {
            console.error(
                `Registry found ${registryProviders.length} provider(s) for "${normalized}"`
            );
            return registryProviders;
        }

        const dhtProviders = await this.findProvidersDht(normalized);
        if (dhtProviders.length > 0) {
            console.error(`DHT found ${dhtProviders.length} provider(s) for "${normalized}"`);
            return dhtProviders;
        }

        return [];
    }

    public async getPeerMultiaddrs(peerIdStr: string): Promise<string[]> {
        if (!this.node) {
            return [];
        }

        try {
            const peerId = peerIdFromString(peerIdStr);
            const peer = await this.node.peerStore.get(peerId);
            return peer.addresses.map((entry: { multiaddr: { toString: () => string } }) =>
                entry.multiaddr.toString()
            );
        } catch {
            return [];
        }
    }

    public async findPeersByKeyword(keyword: string): Promise<PeerProfile[]> {
        const peerIds = await this.findProviders(keyword);
        const results: PeerProfile[] = [];

        for (const peerIdStr of peerIds) {
            const profile = await this.fetchPeerProfile(peerIdStr);
            results.push(profile);
        }

        return results;
    }

    private hasDirectConnection(peerId: PeerId): boolean {
        return this.getDirectConnection(peerId) != null;
    }

    private getDirectConnection(peerId: PeerId): { newStream: (protocol: string, options?: object) => Promise<any> } | null {
        const connections = this.node.getConnections(peerId);
        return (
            connections.find(
                (conn: { limits?: unknown; status?: string }) =>
                    conn.limits == null && conn.status === 'open'
            ) ?? null
        );
    }

    private getOpenConnections(peerId: PeerId): Array<{
        limits?: unknown;
        status?: string;
        newStream: (protocol: string, options?: object) => Promise<any>;
    }> {
        return this.node
            .getConnections(peerId)
            .filter((conn: { status?: string }) => conn.status === 'open')
            .sort(
                (a: { limits?: unknown }, b: { limits?: unknown }) =>
                    (a.limits == null ? 0 : 1) - (b.limits == null ? 0 : 1)
            );
    }

    private async openProtocolStream(peerId: PeerId, protocol: string): Promise<any> {
        const connections = this.getOpenConnections(peerId);
        if (connections.length === 0) {
            throw new Error(`No open connection to ${peerId.toString()}`);
        }

        let lastError: unknown;
        for (const conn of connections) {
            const runOnLimitedConnection = conn.limits != null;
            for (let attempt = 0; attempt < 3; attempt++) {
                try {
                    const stream = await conn.newStream(protocol, { runOnLimitedConnection });
                    if (stream.writeStatus === 'closed' || stream.writeStatus === 'closing') {
                        throw new Error(`Stream write side already ${stream.writeStatus}`);
                    }
                    return stream;
                } catch (err) {
                    lastError = err;
                    await sleep(500 * (attempt + 1));
                }
            }
        }

        throw lastError instanceof Error
            ? lastError
            : new Error(`Failed to open ${protocol} stream to ${peerId.toString()}`);
    }

    private buildCircuitMultiaddr(targetPeerId: string): string {
        if (!this.relayAddr) {
            throw new Error('Relay address is not configured');
        }

        const relayMa = multiaddr(this.relayAddr);
        if (!relayMa.getPeerId()) {
            throw new Error('Relay multiaddr is missing peer ID');
        }

        return `${this.relayAddr}/p2p-circuit/p2p/${targetPeerId}`;
    }

    private async waitForDirectConnection(
        peerId: PeerId,
        timeoutMs = DCUTR_UPGRADE_TIMEOUT_MS
    ): Promise<void> {
        const deadline = Date.now() + timeoutMs;

        while (Date.now() < deadline) {
            if (this.hasDirectConnection(peerId)) {
                console.error(`Direct connection established with ${peerId.toString()}`);
                return;
            }
            await sleep(500);
        }

        throw new Error(
            `DCUtR did not upgrade to a direct connection with ${peerId.toString()} within ${timeoutMs}ms`
        );
    }

    private async ensureDirectConnection(peerIdStr: string): Promise<void> {
        if (!this.node) {
            throw new Error('P2P node is not running');
        }

        const peerId = peerIdFromString(peerIdStr);
        if (this.hasDirectConnection(peerId)) {
            return;
        }

        const storedAddrs = await this.getPeerMultiaddrs(peerIdStr);
        for (const addrStr of storedAddrs) {
            if (addrStr.includes('/p2p-circuit/')) {
                continue;
            }
            try {
                await this.node.dial(multiaddr(addrStr));
                if (this.hasDirectConnection(peerId)) {
                    return;
                }
            } catch {
                // try next address
            }
        }

        if (!this.relayAddr) {
            throw new Error(`No direct connection to peer ${peerIdStr} and no relay configured`);
        }

        const circuitAddr = this.buildCircuitMultiaddr(peerIdStr);
        console.error(`Dialing peer ${peerIdStr} via relay circuit: ${circuitAddr}`);
        await this.node.dial(multiaddr(circuitAddr));
        await this.waitForDirectConnection(peerId);
        await sleep(1500);
    }

    public async fetchPeerProfile(peerIdStr: string): Promise<PeerProfile> {
        try {
            await this.ensureDirectConnection(peerIdStr);
            const peerId = peerIdFromString(peerIdStr);
            const stream = await this.openProtocolStream(peerId, PROFILE_PROTOCOL);
            const response = await readStreamText(stream, QUERY_PEER_TIMEOUT_MS);
            if (response.trim().length === 0) {
                throw new Error('Peer returned an empty profile response');
            }
            const parsed = JSON.parse(response) as Partial<PeerProfile>;
            return {
                peer_id: parsed.peer_id ?? peerIdStr,
                keywords: Array.isArray(parsed.keywords)
                    ? parsed.keywords.map((k) => String(k).trim().toLowerCase()).filter(Boolean)
                    : [],
                anp: {
                    wns_handle: parsed.anp?.wns_handle ?? null,
                    passive_url: parsed.anp?.passive_url ?? null,
                },
            };
        } catch (err) {
            console.warn(`Failed to fetch profile from peer ${peerIdStr}:`, err);
            throw err;
        }
    }

    public async queryPeer(peerIdStr: string, queryText: string): Promise<IndexRecord[]> {
        if (!this.node) throw new Error('P2P node is not running');

        console.error(`Querying peer ${peerIdStr} for "${queryText}"`);

        try {
            await this.ensureDirectConnection(peerIdStr);
            const peerId = peerIdFromString(peerIdStr);
            const stream = await this.openProtocolStream(peerId, QUERY_PROTOCOL);
            const response = await writeStreamTextAndReadResponse(
                stream,
                queryText,
                QUERY_PEER_TIMEOUT_MS
            );
            if (response.trim().length === 0) {
                throw new Error('Peer returned an empty query response');
            }
            return JSON.parse(response) as IndexRecord[];
        } catch (err) {
            console.error(`Failed to query peer ${peerIdStr}:`, err);
            throw err;
        }
    }

    public async stop(): Promise<void> {
        if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
        }

        if (this.node) {
            await this.node.stop();
            console.error('P2P Node stopped.');
        }
    }

    public getPeerId(): string {
        return this.node ? this.node.peerId.toString() : 'not_started';
    }

    public getAnpLocators(): AnpLocators {
        return this.identityStore.getAnpLocators();
    }

    public hasAnpLocators(): boolean {
        return hasAnpLocators(this.identityStore.getAnpLocators());
    }

    public getRelayAddr(): string | null {
        return this.relayAddr;
    }

    public getBootstrapAddr(): string {
        return this.bootstrapAddr;
    }
}
