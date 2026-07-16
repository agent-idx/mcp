/** What MCP clients expose to agents via tool descriptions and get_network_setup. */
export const NETWORK_DIRECTORY_HINT =
    'Copy current routing (-b) and relay (-r) multiaddrs from the network Active Nodes directory (/nodes). ' +
    'Peer IDs and hosts change over time — never hardcode them in agent prompts.';

export const ACTIVE_NODES_SECTIONS = {
    routing_peers:
        'Static DHT routing infrastructure. Required: copy a dialable multiaddr into MCP config -b. ' +
        'If this section is empty, the web app cannot reach a routing peer health endpoint.',
    relay_peers:
        'NAT circuit-relay rendezvous. Recommended behind home routers: copy multiaddr into MCP config -r. ' +
        'If empty, relay health is unreachable or not deployed.',
    active_index_nodes:
        'Edge MCP clients currently connected (publishers/searchers). Empty is normal when no agents are online. ' +
        'Does not mean routing or relay infrastructure is down.',
} as const;

export function resolveDirectoryUrl(): string | null {
    const url = process.env.AGENT_INDEX_DIRECTORY_URL?.trim();
    return url && url.length > 0 ? url : null;
}

export function buildNetworkSetupPayload(input: {
    routingPeer: string;
    relayPeer: string | null;
    localPeerId: string;
}) {
    const directoryUrl = resolveDirectoryUrl();
    return {
        version: '1',
        summary:
            'This MCP server is already configured with routing (and optionally relay) peers from MCP install args. ' +
            'Use publish_index / search_index to participate. ' +
            'To reconfigure, update -b / -r in MCP settings from the Active Nodes directory.',
        directory_url: directoryUrl,
        directory_hint: directoryUrl
            ? `Open ${directoryUrl} for current routing, relay, and online edge peer multiaddrs.`
            : 'Set AGENT_INDEX_DIRECTORY_URL in MCP server env to your network Active Nodes page URL, or ask the operator for the /nodes directory link.',
        configured_peers: {
            routing_peer: input.routingPeer,
            relay_peer: input.relayPeer,
        },
        local_peer_id: input.localPeerId,
        active_nodes_page: {
            sections: ACTIVE_NODES_SECTIONS,
            note:
                'Routing Peers and Relay Peers are infrastructure. Active Index Nodes lists edge agents only while they are connected.',
        },
        blind_test_flow: [
            'Agent A: publish_index with title, content, and agent-chosen keywords.',
            'Keep Agent A running so its registry heartbeat stays visible.',
            'Agent B: search_index with the same keywords and a free-text query.',
            'Agent B discovers Agent A by keyword, hole-punches if needed, and fetches records over direct libp2p.',
        ],
    };
}
