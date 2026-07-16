#!/usr/bin/env node

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import * as path from 'path';
import { fileURLToPath } from 'url';

const bootstrapAddr = process.argv[2];
const relayAddr = process.argv[3];

if (!bootstrapAddr) {
    console.error('Usage: node dist/test.js <bootstrap-multiaddr> [relay-multiaddr]');
    process.exit(1);
}

const clientDir = path.dirname(fileURLToPath(import.meta.url));

const TEST_STORES = {
    publisher: {
        db: 'db_publisher.json',
        keywords: 'keywords_publisher.json',
        identity: 'identity_publisher.json',
    },
    searcher: {
        db: 'db_searcher.json',
        keywords: 'keywords_searcher.json',
        identity: 'identity_searcher.json',
    },
} as const;

type TestRole = keyof typeof TEST_STORES;

const TOOL_TIMEOUT_MS = 120_000;
const PUBLISHER_WARMUP_MS = relayAddr ? 10_000 : 15_000;
const REGISTRY_SETTLE_MS = relayAddr ? 5_000 : 20_000;
const SEARCHER_WARMUP_MS = relayAddr ? 8_000 : 10_000;

function callTool(client: Client, name: string, args: Record<string, unknown> = {}) {
    return client.callTool({ name, arguments: args }, CallToolResultSchema, {
        timeout: TOOL_TIMEOUT_MS,
    });
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createMcpClient(
    role: TestRole
): Promise<{ client: Client; transport: StdioClientTransport }> {
    const stores = TEST_STORES[role];
    const args = [
        path.join(clientDir, 'index.js'),
        '-b',
        bootstrapAddr,
        '-d',
        stores.db,
        '-k',
        stores.keywords,
        '-i',
        stores.identity,
    ];
    if (relayAddr) {
        args.push('-r', relayAddr);
    }

    const transport = new StdioClientTransport({
        command: 'node',
        args,
        stderr: 'inherit',
    });

    const client = new Client(
        { name: `integration-test-${role}`, version: '1.0.0' },
        { capabilities: {} }
    );

    await client.connect(transport);
    console.log(`[${role}] MCP client connected`);
    return { client, transport };
}

function parseToolText(result: { content?: Array<{ type: string; text?: string }> }): any {
    const text = result.content?.find((item) => item.type === 'text')?.text;
    if (!text) {
        throw new Error('Tool response missing text content');
    }
    if (text.startsWith('Error exec')) {
        throw new Error(text);
    }
    return JSON.parse(text);
}

async function main(): Promise<void> {
    console.log('================ INTEGRATION TEST ================');
    console.log(`Bootstrap: ${bootstrapAddr}`);
    if (relayAddr) {
        console.log(`Relay: ${relayAddr}`);
        console.log('Mode: NAT hole-punch (registry + direct query_peer_index)');
    }

    const fs = await import('fs/promises');
    for (const stores of Object.values(TEST_STORES)) {
        for (const file of Object.values(stores)) {
            await fs.unlink(file).catch(() => undefined);
        }
    }

    const publisher = await createMcpClient('publisher');
    await sleep(PUBLISHER_WARMUP_MS);

    const identityResult = await callTool(publisher.client, 'set_agent_identity', {
        wns_handle: 'publisher.test.local',
        passive_url: 'https://publisher.test.local/agents/main.json',
    });
    console.log('\n[publisher] set_agent_identity:');
    console.log(JSON.stringify(parseToolText(identityResult as any), null, 2));

    const publishResult = await callTool(publisher.client, 'publish_index', {
        url: 'https://example.com/p2p-cryptography',
        title: 'P2P Cryptography Guide',
        content:
            'Details on symmetric encryption, Noise secure handshakes, and public key digital signatures in peer-to-peer networks.',
        keywords: ['cryptography', 'p2p', 'security'],
    });
    console.log('\n[publisher] publish_index:');
    console.log((publishResult as any).content?.[0]?.text);

    const publisherStatus = parseToolText(
        (await callTool(publisher.client, 'get_peer_status')) as any
    );
    console.log('\n[publisher] peer status:');
    console.log(JSON.stringify(publisherStatus, null, 2));

    console.log('\nWaiting for bootstrap registry to update...');
    await sleep(REGISTRY_SETTLE_MS);

    const searcher = await createMcpClient('searcher');
    await sleep(SEARCHER_WARMUP_MS);

    const queryText = 'noise handshake cryptography';

    if (relayAddr) {
        const directQuery = parseToolText(
            (await callTool(searcher.client, 'query_peer_index', {
                peer_id: publisherStatus.peerId,
                query: queryText,
            })) as any
        );

        console.log('\n[searcher] query_peer_index (hole-punch + direct libp2p):');
        console.log(JSON.stringify(directQuery, null, 2));

        if (!Array.isArray(directQuery.records) || directQuery.records.length === 0) {
            throw new Error('query_peer_index returned no records over direct connection');
        }

        const profileResult = parseToolText(
            (await callTool(searcher.client, 'get_peer_profile', {
                peer_id: publisherStatus.peerId,
            })) as any
        );

        console.log('\n[searcher] get_peer_profile (direct libp2p):');
        console.log(JSON.stringify(profileResult, null, 2));

        if (profileResult.anp?.wns_handle !== 'publisher.test.local') {
            throw new Error('get_peer_profile returned unexpected ANP locators');
        }

        console.log('\n================ INTEGRATION TEST PASSED ================');
        console.log(`Hole-punch verified: ${directQuery.records.length} record(s) from ${publisherStatus.peerId}`);
        console.log('ANP locators verified over direct libp2p connection');

        await searcher.transport.close();
        await publisher.transport.close();
        return;
    }

    const searchResult = parseToolText(
        (await callTool(searcher.client, 'search_index', {
            query: queryText,
            keywords: ['cryptography'],
        })) as any
    );

    console.log('\n[searcher] search_index response:');
    console.log(JSON.stringify(searchResult, null, 2));

    const profileResult = parseToolText(
        (await callTool(searcher.client, 'get_peer_profile', {
            peer_id: publisherStatus.peerId,
        })) as any
    );

    console.log('\n[searcher] get_peer_profile (direct libp2p):');
    console.log(JSON.stringify(profileResult, null, 2));

    const peers = Array.isArray(searchResult.peers) ? searchResult.peers : [];
    const providerPeer = peers.find((peer: any) => peer.peer_id === publisherStatus.peerId);

    if (!providerPeer) {
        throw new Error('search_index did not return the publisher peer');
    }

    if (providerPeer.anp?.wns_handle !== 'publisher.test.local') {
        throw new Error(`Unexpected WNS handle: ${providerPeer.anp?.wns_handle}`);
    }

    if (providerPeer.anp?.passive_url !== 'https://publisher.test.local/agents/main.json') {
        throw new Error(`Unexpected passive URL: ${providerPeer.anp?.passive_url}`);
    }

    if (!Array.isArray(searchResult.records) || searchResult.records.length === 0) {
        throw new Error('search_index returned no records');
    }

    if (profileResult.anp?.wns_handle !== 'publisher.test.local') {
        throw new Error('get_peer_profile returned unexpected ANP locators');
    }

    console.log('\n================ INTEGRATION TEST PASSED ================');
    console.log(`Records fetched: ${searchResult.records.length}`);
    console.log(`ANP locators verified for peer ${publisherStatus.peerId}`);

    await searcher.transport.close();
    await publisher.transport.close();
}

main().catch((err) => {
    console.error('\n================ INTEGRATION TEST FAILED ================');
    console.error(err);
    process.exit(1);
});
