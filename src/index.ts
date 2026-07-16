#!/usr/bin/env node

import { program } from 'commander';
import { IndexDb } from './db.js';
import { KeywordStore } from './keywords.js';
import { IdentityStore } from './identity.js';
import { P2pNode } from './p2p.js';
import { runMcpServer } from './mcp.js';

program
    .name('agent-index-mcp')
    .description('MCP server client for P2P Agent Index Network')
    .requiredOption(
        '-b, --bootstrap <multiaddr>',
        'Routing peer multiaddr (-b). Copy from the network Active Nodes directory; do not hardcode.'
    )
    .option(
        '-r, --relay <multiaddr>',
        'Relay peer multiaddr (-r) for NAT hole-punching. Copy from Active Nodes when behind a home router.'
    )
    .option('-d, --db <path>', 'Local JSON index store path', 'index_store.json')
    .option('-k, --keywords <path>', 'Local JSON keyword store path', 'keywords.json')
    .option('-i, --identity <path>', 'Local JSON ANP identity store path', 'agent_identity.json')
    .parse(process.argv);

const options = program.opts();

async function main() {
    console.error('Initializing Agent Index client...');
    console.error(`Routing peer address: ${options.bootstrap}`);
    if (options.relay) {
        console.error(`Relay peer address: ${options.relay}`);
    }
    console.error(`Index store path: ${options.db}`);
    console.error(`Keyword store path: ${options.keywords}`);
    console.error(`Identity store path: ${options.identity}`);

    const db = new IndexDb(options.db);
    const keywordStore = new KeywordStore(options.keywords);
    const identityStore = new IdentityStore(options.identity);
    const p2pNode = new P2pNode(
        options.bootstrap,
        db,
        keywordStore,
        identityStore,
        options.relay
    );

    // Start MCP immediately; P2P connects in the background so stdio handshake is not blocked.
    void p2pNode.start().catch((err) => {
        console.error('Fatal P2P startup error:', err);
        process.exit(1);
    });

    await runMcpServer(p2pNode, db, keywordStore, identityStore);

    const shutdown = async () => {
        console.error('Shutting down Agent Index client...');
        try {
            await p2pNode.stop();
        } catch (err) {
            console.error('Error stopping P2P Node:', err);
        }
        process.exit(0);
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}

main().catch((err) => {
    console.error('Fatal initialization error:', err);
    process.exit(1);
});
