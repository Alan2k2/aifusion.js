import crypto from 'node:crypto';

/**
 * Zero-dependency real-time pub/sub channel hub with SSE streaming and presence tracking.
 */
export function createChannelHub() {
  const channels = new Map(); // channelName -> Map<clientId, { res, member }>

  function getChannel(name) {
    if (!channels.has(name)) {
      channels.set(name, new Map());
    }
    return channels.get(name);
  }

  function subscribe(channelName, rawReq, rawRes, member = null) {
    const clientId = crypto.randomUUID();
    const ch = getChannel(channelName);

    rawRes.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive'
    });
    rawRes.write(`event: connected\ndata: ${JSON.stringify({ clientId, channel: channelName })}\n\n`);

    const entry = { res: rawRes, member: member || { id: clientId } };
    ch.set(clientId, entry);

    publish(channelName, 'presence.join', { member: entry.member, count: ch.size });

    rawReq.on('close', () => {
      ch.delete(clientId);
      if (ch.size === 0) {
        channels.delete(channelName);
      } else {
        publish(channelName, 'presence.leave', { member: entry.member, count: ch.size });
      }
    });

    return clientId;
  }

  function publish(channelName, event, data) {
    const ch = channels.get(channelName);
    if (!ch) return 0;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    let delivered = 0;
    for (const { res } of ch.values()) {
      if (!res.writableEnded) {
        res.write(payload);
        delivered += 1;
      }
    }
    return delivered;
  }

  function members(channelName) {
    const ch = channels.get(channelName);
    if (!ch) return [];
    return [...ch.values()].map((e) => e.member);
  }

  function closeAll() {
    for (const ch of channels.values()) {
      for (const { res } of ch.values()) {
        if (!res.writableEnded) res.end();
      }
    }
    channels.clear();
  }

  return {
    subscribe,
    publish,
    members,
    channelCount: () => channels.size,
    closeAll
  };
}

export function realtimePlugin() {
  return {
    name: '@aifusion/realtime',
    install(kernel) {
      const hub = createChannelHub();
      kernel.container.value('realtime.hub', hub);
      kernel.onShutdown(() => hub.closeAll());
      kernel.extendContext(() => ({ realtime: hub }));
    }
  };
}
