import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { startServer } from '../../electron/server';

const dirs = () => ({
  home: fs.mkdtempSync(path.join(os.tmpdir(), 'zt-pilot-home-')),
  staticDir: (() => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-pilot-static-'));
    fs.writeFileSync(path.join(d, 'index.html'), '<!doctype html><title>x</title>');
    return d;
  })(),
});

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
});
const start = async (token = 'tok-123', port?: number) => {
  const server = await startServer({ ...dirs(), token, port });
  open.push(server);
  return server;
};

describe('startServer', () => {
  it('starts on a random local port, answers with the token and refuses without it', async () => {
    const { origin } = await start();
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect((await fetch(`${origin}/api/state`)).status).toBe(401);
    expect((await fetch(`${origin}/api/state`, { headers: { authorization: 'Bearer tok-123' } })).status).toBe(200);
    expect((await fetch(`${origin}/`)).status).toBe(200);
  });

  it('gives two servers two different ports', async () => {
    const a = await start();
    const b = await start();
    expect(a.origin).not.toBe(b.origin);
  });

  it('releases the port when closed', async () => {
    const server = await start();
    await server.close();
    await expect(fetch(`${server.origin}/`)).rejects.toThrow();
  });

  /** A port nothing is listening on right now. */
  const freePort = () =>
    new Promise<number>((resolve) => {
      const probe = net.createServer().listen(0, '127.0.0.1', () => {
        const { port } = probe.address() as net.AddressInfo;
        probe.close(() => resolve(port));
      });
    });

  it('uses the port it is asked for, so the page keeps the same address, and so its saved settings, from one launch to the next', async () => {
    const port = await freePort();
    const first = await start('tok-123', port);
    expect(first.origin).toBe(`http://127.0.0.1:${port}`);
    await first.close();
    const second = await start('tok-456', port);
    expect(second.origin).toBe(first.origin);
  });

  it('falls back to a free port when the one it is asked for is taken', async () => {
    const taken = await start();
    const port = Number(new URL(taken.origin).port);
    const other = await start('tok-123', port);
    expect(other.origin).not.toBe(taken.origin);
    expect((await fetch(`${other.origin}/api/state`, { headers: { authorization: 'Bearer tok-123' } })).status).toBe(200);
  });
});
