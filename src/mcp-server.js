#!/usr/bin/env node
/**
 * FN Gig Radar — Local MCP Server (stdio JSON-RPC 2.0, zero external dependencies)
 * Exposes gig pipeline, schedule, and guarded Field Nation connector tools to any MCP client.
 */
const readline = require('readline');
const db = require('./db');
const fnConnector = require('./fn-connector');

const TOOLS = [
  {
    name: 'get_status',
    description: 'Get FN Gig Radar pipeline stats, earnings, and Field Nation safety status',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_gigs',
    description: 'List Field Nation gigs with optional filter (matched|filtered) and limit',
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string', enum: ['matched', 'filtered'] },
        limit: { type: 'number', default: 20 },
      },
    },
  },
  {
    name: 'get_schedule',
    description: 'List accepted Field Nation gigs sorted by schedule date/time',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'accept_gig',
    description: 'Mark a gig as accepted in the local pipeline/schedule',
    inputSchema: {
      type: 'object',
      properties: { work_order_id: { type: 'string' } },
      required: ['work_order_id'],
    },
  },
  {
    name: 'request_work_order',
    description: 'Trigger guarded Field Nation browser request (respects Safe Mode, cooldowns, and circuit breaker)',
    inputSchema: {
      type: 'object',
      properties: { work_order_id: { type: 'string' } },
      required: ['work_order_id'],
    },
  },
];

async function handleToolCall(name, args = {}) {
  switch (name) {
    case 'get_status':
      return {
        gigs: db.getGigStats(),
        earnings: db.getEarningsStats(),
        todayGigs: db.getTodayGigCount(),
        fnConnector: fnConnector.getStatus(),
      };
    case 'list_gigs':
      return { gigs: db.getGigs(args.limit || 20, 0, args.filter || null) };
    case 'get_schedule':
      return { gigs: db.getAcceptedGigs() };
    case 'accept_gig':
      if (!args.work_order_id) throw new Error('work_order_id required');
      db.updateGig(String(args.work_order_id), { status: 'accepted' });
      return { accepted: true, work_order_id: String(args.work_order_id) };
    case 'request_work_order': {
      if (!args.work_order_id) throw new Error('work_order_id required');
      const url = `https://app.fieldnation.com/workorders/${encodeURIComponent(String(args.work_order_id))}`;
      return fnConnector.requestWorkOrder(url);
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function handleRpc(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'fn-gig-radar', version: '1.0.0' },
      },
    };
  }
  if (method === 'notifications/initialized') return null;
  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  }
  if (method === 'tools/call') {
    try {
      const data = await handleToolCall(params?.name, params?.arguments);
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] },
      };
    } catch (e) {
      return {
        jsonrpc: '2.0',
        id,
        result: { isError: true, content: [{ type: 'text', text: e.message }] },
      };
    }
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

if (require.main === module) {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on('line', async line => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const msg = JSON.parse(trimmed);
      const reply = await handleRpc(msg);
      if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
    } catch (e) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: e.message } }) + '\n');
    }
  });
}

module.exports = { TOOLS, handleToolCall, handleRpc };
