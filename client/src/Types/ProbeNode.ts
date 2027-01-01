export const ProbeNodeTransports = ["https", "vpc"] as const;
export type ProbeNodeTransport = (typeof ProbeNodeTransports)[number];

export interface ProbeNode {
	id: string;
	name: string;
	transport: ProbeNodeTransport;
	url: string;
	vpcBinding: string | null;
	isDefault: boolean;
	secretConfigured: boolean;
	accessConfigured: boolean;
	readOnly: boolean;
	monitorCount: number;
}

export interface ProbeNodesResponse {
	nodes: ProbeNode[];
	vpcBindings: string[];
}

export const PROBE_NODES_ENDPOINT = "/settings/probe-nodes";
