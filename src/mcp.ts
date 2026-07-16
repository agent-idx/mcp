import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { P2pNode } from './p2p.js';
import { IndexDb, IndexRecord } from './db.js';
import { KeywordStore, normalizeKeywords } from './keywords.js';
import { IdentityStore } from './identity.js';
import { AnpLocators, PeerProfile, hasAnpLocators } from './anp.js';
import { NETWORK_DIRECTORY_HINT, buildNetworkSetupPayload } from './network-docs.js';

const TOOL_NETWORK_PREFIX =
    'Agent Index P2P network. Routing/relay addresses are already configured at MCP install (-b/-r from Active Nodes). ';

function asStringArray(value: unknown, fieldName: string): string[] {
    if (!Array.isArray(value)) {
        throw new Error(`${fieldName} must be an array of strings`);
    }
    return value.map((item) => String(item));
}

function mergeRecords(records: IndexRecord[]): IndexRecord[] {
    const byUrl = new Map<string, IndexRecord>();
    for (const record of records) {
        byUrl.set(record.url, record);
    }
    return Array.from(byUrl.values());
}

function buildPeerDiscovery(
    profile: PeerProfile,
    multiaddrs: string[],
    matchedKeywords: string[],
    recordsFetched: number,
    fetchError: string | null,
    profileFetchError: string | null = null
) {
    return {
        peer_id: profile.peer_id,
        multiaddrs,
        matched_keywords: matchedKeywords,
        records_fetched: recordsFetched,
        fetch_error: fetchError,
        profile_fetch_error: profileFetchError,
        anp: profile.anp,
    };
}

export async function runMcpServer(
    p2pNode: P2pNode,
    db: IndexDb,
    keywordStore: KeywordStore,
    identityStore: IdentityStore
): Promise<void> {
    const server = new Server(
        {
            name: 'agent-index-mcp',
            version: '0.4.0',
        },
        {
            capabilities: {
                tools: {},
            },
        }
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => {
        return {
            tools: [
                {
                    name: 'get_network_setup',
                    description:
                        'Start here: how this MCP server connects to the Agent Index network, where to find current routing/relay multiaddrs (Active Nodes directory), and what each explorer section means. No hardcoded peer addresses.',
                    inputSchema: {
                        type: 'object',
                        properties: {},
                    },
                },
                {
                    name: 'publish_index',
                    description:
                        `${TOOL_NETWORK_PREFIX}Publish a page summary locally and advertise agent-chosen keywords for peer discovery.`,
                    inputSchema: {
                        type: 'object',
                        properties: {
                            url: { type: 'string', description: 'Page URL' },
                            title: { type: 'string', description: 'Page title' },
                            content: { type: 'string', description: 'Raw text content of the page' },
                            keywords: {
                                type: 'array',
                                items: { type: 'string' },
                                description: 'Keywords the agent wants to advertise for discovery',
                            },
                        },
                        required: ['url', 'title', 'content', 'keywords'],
                    },
                },
                {
                    name: 'search_index',
                    description:
                        `${TOOL_NETWORK_PREFIX}Discover other edge peers by keywords, fetch their index records and ANP locators over direct libp2p. Empty peers usually means no publisher is online for those keywords — not that infrastructure is down. Call get_network_setup if unsure.`,
                    inputSchema: {
                        type: 'object',
                        properties: {
                            query: { type: 'string', description: 'Free-text query used when fetching records from peers' },
                            keywords: {
                                type: 'array',
                                items: { type: 'string' },
                                description: 'Keywords used for DHT peer discovery',
                            },
                        },
                        required: ['query', 'keywords'],
                    },
                },
                {
                    name: 'set_agent_identity',
                    description:
                        'Set ANP locators advertised to other edge peers: WNS handle (active discovery) and/or passive Agent Description URL.',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            wns_handle: {
                                type: 'string',
                                description: 'WNS handle for ANP active discovery (e.g. alice.example.com)',
                            },
                            passive_url: {
                                type: 'string',
                                description: 'HTTPS Agent Description URL for ANP passive discovery',
                            },
                        },
                    },
                },
                {
                    name: 'get_agent_identity',
                    description: 'Get this peer libp2p ID and locally configured ANP locators.',
                    inputSchema: {
                        type: 'object',
                        properties: {},
                    },
                },
                {
                    name: 'add_keywords',
                    description: 'Add keywords to this peer advertisement list and publish them to the DHT.',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            keywords: {
                                type: 'array',
                                items: { type: 'string' },
                            },
                        },
                        required: ['keywords'],
                    },
                },
                {
                    name: 'remove_keywords',
                    description: 'Remove keywords from this peer advertisement list.',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            keywords: {
                                type: 'array',
                                items: { type: 'string' },
                            },
                        },
                        required: ['keywords'],
                    },
                },
                {
                    name: 'set_keywords',
                    description: 'Replace the peer advertisement keyword list and re-publish to the DHT.',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            keywords: {
                                type: 'array',
                                items: { type: 'string' },
                            },
                        },
                        required: ['keywords'],
                    },
                },
                {
                    name: 'find_peers_by_keyword',
                    description:
                        'Discover peers advertising a keyword and fetch their ANP locators over direct libp2p without fetching index records.',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            keyword: { type: 'string', description: 'Keyword to look up in the DHT' },
                        },
                        required: ['keyword'],
                    },
                },
                {
                    name: 'get_peer_profile',
                    description: 'Fetch ANP locators and advertised keywords directly from another edge peer over libp2p.',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            peer_id: { type: 'string', description: 'Provider libp2p Peer ID' },
                        },
                        required: ['peer_id'],
                    },
                },
                {
                    name: 'query_peer_index',
                    description:
                        'Query another edge peer index directly over libp2p (hole-punch via relay when needed). Bypasses DHT discovery.',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            peer_id: { type: 'string', description: 'Provider libp2p Peer ID' },
                            query: { type: 'string', description: 'Free-text query passed to the remote peer index' },
                        },
                        required: ['peer_id', 'query'],
                    },
                },
                {
                    name: 'get_peer_status',
                    description:
                        'Local edge peer ID, keyword/record counts, and ANP locators. Does not list network infrastructure — use get_network_setup for routing/relay directory guidance.',
                    inputSchema: {
                        type: 'object',
                        properties: {},
                    },
                },
            ],
        };
    });

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
        const { name, arguments: args } = request.params;

        try {
            if (name === 'get_network_setup') {
                return {
                    content: [{
                        type: 'text',
                        text: JSON.stringify(
                            buildNetworkSetupPayload({
                                routingPeer: p2pNode.getBootstrapAddr(),
                                relayPeer: p2pNode.getRelayAddr(),
                                localPeerId: p2pNode.getPeerId(),
                            }),
                            null,
                            2
                        ),
                    }],
                };
            }

            if (name === 'publish_index') {
                const { url, title, content, keywords } = args as {
                    url: string;
                    title: string;
                    content: string;
                    keywords: string[];
                };

                const normalizedKeywords = normalizeKeywords(asStringArray(keywords, 'keywords'));
                if (normalizedKeywords.length === 0) {
                    throw new Error('keywords must include at least one non-empty value');
                }

                const summary = content.length > 500 ? `${content.substring(0, 500)}...` : content;
                const record = {
                    url,
                    title,
                    summary,
                    keywords: normalizedKeywords,
                    crawled_at: new Date().toISOString(),
                    author_peer_id: p2pNode.getPeerId(),
                };

                db.insertRecord(record);
                keywordStore.addKeywords(normalizedKeywords);
                await p2pNode.updateAdvertisedKeywords(true);

                return {
                    content: [{
                        type: 'text',
                        text: `Index published for "${title}" with keywords: ${normalizedKeywords.join(', ')} (confirmed on routing peer registry)`,
                    }],
                };
            }

            if (name === 'search_index') {
                const { query, keywords } = args as { query: string; keywords: string[] };
                const normalizedKeywords = normalizeKeywords(asStringArray(keywords, 'keywords'));
                if (normalizedKeywords.length === 0) {
                    throw new Error('keywords must include at least one non-empty value');
                }

                let results = db.searchRecords(query);
                const peerMatches = new Map<string, Set<string>>();

                for (const keyword of normalizedKeywords) {
                    const providers = await p2pNode.findProviders(keyword);
                    for (const provider of providers) {
                        if (!peerMatches.has(provider)) {
                            peerMatches.set(provider, new Set());
                        }
                        peerMatches.get(provider)!.add(keyword);
                    }
                }

                const localPeerId = p2pNode.getPeerId();
                const peers = [];
                for (const [providerPeerId, matchedKeywordsSet] of peerMatches.entries()) {
                    if (providerPeerId === localPeerId) {
                        continue;
                    }

                    const matchedKeywords = Array.from(matchedKeywordsSet);
                    let recordsFetched = 0;
                    let fetchError: string | null = null;

                    try {
                        const peerRecords = await p2pNode.queryPeer(providerPeerId, query);
                        recordsFetched = peerRecords.length;
                        results = mergeRecords([...results, ...peerRecords]);
                    } catch (err: any) {
                        fetchError = err?.message ?? 'Failed to fetch index records';
                        console.error(`Failed to retrieve results from peer ${providerPeerId}:`, err);
                    }

                    let profileFetchError: string | null = null;
                    let profile: PeerProfile = {
                        peer_id: providerPeerId,
                        keywords: [],
                        anp: { wns_handle: null, passive_url: null },
                    };

                    try {
                        profile = await p2pNode.fetchPeerProfile(providerPeerId);
                    } catch (err: any) {
                        profileFetchError = err?.message ?? 'Failed to fetch peer profile';
                        console.error(`Failed to fetch profile from peer ${providerPeerId}:`, err);
                    }

                    const multiaddrs = await p2pNode.getPeerMultiaddrs(providerPeerId);
                    peers.push(
                        buildPeerDiscovery(
                            profile,
                            multiaddrs,
                            matchedKeywords,
                            recordsFetched,
                            fetchError,
                            profileFetchError
                        )
                    );
                }

                const response = {
                    version: '1',
                    query,
                    keywords: normalizedKeywords,
                    records: results,
                    peers,
                    local_peer: {
                        peer_id: p2pNode.getPeerId(),
                        anp: identityStore.getAnpLocators(),
                    },
                };

                return {
                    content: [{
                        type: 'text',
                        text: JSON.stringify(response, null, 2),
                    }],
                };
            }

            if (name === 'set_agent_identity') {
                const input = args as { wns_handle?: string; passive_url?: string };
                const anp = identityStore.setAnpLocators({
                    wns_handle: input.wns_handle,
                    passive_url: input.passive_url,
                });
                await p2pNode.refreshAnpLocators();

                return {
                    content: [{
                        type: 'text',
                        text: JSON.stringify({ peer_id: p2pNode.getPeerId(), anp }, null, 2),
                    }],
                };
            }

            if (name === 'get_agent_identity') {
                return {
                    content: [{
                        type: 'text',
                        text: JSON.stringify({
                            peer_id: p2pNode.getPeerId(),
                            anp: identityStore.getAnpLocators(),
                            has_anp_locators: hasAnpLocators(identityStore.getAnpLocators()),
                        }, null, 2),
                    }],
                };
            }

            if (name === 'add_keywords') {
                const keywords = normalizeKeywords(asStringArray((args as any).keywords, 'keywords'));
                if (keywords.length === 0) {
                    throw new Error('keywords must include at least one non-empty value');
                }

                const updated = keywordStore.addKeywords(keywords);
                await p2pNode.updateAdvertisedKeywords();

                return {
                    content: [{
                        type: 'text',
                        text: JSON.stringify({ keywords: updated }, null, 2),
                    }],
                };
            }

            if (name === 'remove_keywords') {
                const keywords = normalizeKeywords(asStringArray((args as any).keywords, 'keywords'));
                const updated = keywordStore.removeKeywords(keywords);
                await p2pNode.updateAdvertisedKeywords();

                return {
                    content: [{
                        type: 'text',
                        text: JSON.stringify({ keywords: updated }, null, 2),
                    }],
                };
            }

            if (name === 'set_keywords') {
                const keywords = normalizeKeywords(asStringArray((args as any).keywords, 'keywords'));
                const updated = keywordStore.setKeywords(keywords);
                await p2pNode.updateAdvertisedKeywords();

                return {
                    content: [{
                        type: 'text',
                        text: JSON.stringify({ keywords: updated }, null, 2),
                    }],
                };
            }

            if (name === 'find_peers_by_keyword') {
                const keyword = String((args as any).keyword ?? '').trim();
                if (keyword.length === 0) {
                    throw new Error('keyword is required');
                }

                const profiles = await p2pNode.findPeersByKeyword(keyword);
                const peers = [];
                for (const profile of profiles) {
                    const multiaddrs = await p2pNode.getPeerMultiaddrs(profile.peer_id);
                    peers.push({
                        peer_id: profile.peer_id,
                        multiaddrs,
                        matched_keywords: [keyword.trim().toLowerCase()],
                        anp: profile.anp,
                    });
                }

                return {
                    content: [{
                        type: 'text',
                        text: JSON.stringify({
                            version: '1',
                            keyword: keyword.trim().toLowerCase(),
                            peers,
                        }, null, 2),
                    }],
                };
            }

            if (name === 'get_peer_profile') {
                const peerId = String((args as any).peer_id ?? '').trim();
                if (peerId.length === 0) {
                    throw new Error('peer_id is required');
                }

                const profile = await p2pNode.fetchPeerProfile(peerId);
                const multiaddrs = await p2pNode.getPeerMultiaddrs(peerId);

                return {
                    content: [{
                        type: 'text',
                        text: JSON.stringify({
                            ...profile,
                            multiaddrs,
                        }, null, 2),
                    }],
                };
            }

            if (name === 'query_peer_index') {
                const peerId = String((args as any).peer_id ?? '').trim();
                const query = String((args as any).query ?? '').trim();
                if (peerId.length === 0) {
                    throw new Error('peer_id is required');
                }
                if (query.length === 0) {
                    throw new Error('query is required');
                }

                const records = await p2pNode.queryPeer(peerId, query);
                return {
                    content: [{
                        type: 'text',
                        text: JSON.stringify({
                            peer_id: peerId,
                            query,
                            records,
                        }, null, 2),
                    }],
                };
            }

            if (name === 'get_peer_status') {
                const anp: AnpLocators = identityStore.getAnpLocators();
                return {
                    content: [{
                        type: 'text',
                        text: JSON.stringify({
                            peerId: p2pNode.getPeerId(),
                            status: 'ONLINE',
                            keywordCount: keywordStore.getKeywords().length,
                            localRecordsCount: db.getRecords().length,
                            hasAnpLocators: hasAnpLocators(anp),
                            anp,
                            routingPeer: p2pNode.getBootstrapAddr(),
                            relayPeer: p2pNode.getRelayAddr(),
                            networkDirectoryHint: NETWORK_DIRECTORY_HINT,
                        }, null, 2),
                    }],
                };
            }

            throw new Error(`Tool not found: ${name}`);
        } catch (error: any) {
            console.error('MCP tool execution error:', error);
            return {
                isError: true,
                content: [{
                    type: 'text',
                    text: `Error executing tool "${name}": ${error.message}`,
                }],
            };
        }
    });

    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error('MCP StdioServer transport connected.');
}
