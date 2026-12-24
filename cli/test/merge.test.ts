import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeJsonServer, upsertTomlTables } from '../src/connect/merge.ts';

test('json: adds the server and keeps other servers and keys', () => {
  const before = JSON.stringify({ theme: 'dark', mcpServers: { other: { url: 'http://o' } } });
  const after = JSON.parse(mergeJsonServer(before, ['mcpServers'], 'scrutifai', { url: 'http://s/mcp' }));
  assert.deepEqual(after, { theme: 'dark', mcpServers: { other: { url: 'http://o' }, scrutifai: { url: 'http://s/mcp' } } });
});

test('json: replaces an old scrutifai entry', () => {
  const before = JSON.stringify({ mcpServers: { scrutifai: { url: 'old', extra: 1 } } });
  const after = JSON.parse(mergeJsonServer(before, ['mcpServers'], 'scrutifai', { url: 'new' }));
  assert.deepEqual(after.mcpServers.scrutifai, { url: 'new' });
});

test('json: a missing or empty file starts a new object; nested key paths are made', () => {
  assert.deepEqual(JSON.parse(mergeJsonServer(null, ['mcpServers'], 'scrutifai', { a: 1 })), { mcpServers: { scrutifai: { a: 1 } } });
  assert.deepEqual(JSON.parse(mergeJsonServer('  \n', ['mcp', 'servers'], 'scrutifai', { a: 1 })), { mcp: { servers: { scrutifai: { a: 1 } } } });
});

test('json: comments, invalid JSON or a non-object section are refused (never overwritten)', () => {
  assert.throws(() => mergeJsonServer('{ // c\n "a": 1 }', ['mcpServers'], 'scrutifai', {}));
  assert.throws(() => mergeJsonServer('[1,2]', ['mcpServers'], 'scrutifai', {}));
  assert.throws(() => mergeJsonServer('{"mcpServers": []}', ['mcpServers'], 'scrutifai', {}));
});

test('toml: appends the tables to a file with other servers and settings', () => {
  const before = 'model = "o3"\n\n[mcp_servers.other]\ncommand = "x"\nargs = ["a"]\n';
  const after = upsertTomlTables(before, 'mcp_servers.scrutifai', '[mcp_servers.scrutifai]\nurl = "http://s/mcp"\n');
  assert.equal(after, 'model = "o3"\n\n[mcp_servers.other]\ncommand = "x"\nargs = ["a"]\n\n[mcp_servers.scrutifai]\nurl = "http://s/mcp"\n');
});

test('toml: replaces an old scrutifai table and its sub-tables, keeps what follows', () => {
  const before = [
    '[mcp_servers.scrutifai]', 'url = "old"', '', '[mcp_servers.scrutifai.http_headers]', 'Authorization = "Bearer old"', '',
    '[mcp_servers.other]', 'command = "x"', '',
  ].join('\n');
  const after = upsertTomlTables(before, 'mcp_servers.scrutifai', '[mcp_servers.scrutifai]\nurl = "new"\n');
  assert.equal(after, '[mcp_servers.other]\ncommand = "x"\n\n[mcp_servers.scrutifai]\nurl = "new"\n');
});

test('toml: quoted table names count as the same table', () => {
  const before = '[mcp_servers."scrutifai"]\nurl = "old"\n';
  assert.equal(upsertTomlTables(before, 'mcp_servers.scrutifai', '[mcp_servers.scrutifai]\nurl = "new"\n'),
    '[mcp_servers.scrutifai]\nurl = "new"\n');
});

test('toml: the server set some other way (dotted keys or inline table) is refused', () => {
  assert.equal(upsertTomlTables('mcp_servers.scrutifai.url = "x"\n', 'mcp_servers.scrutifai', '[x]\n'), null);
  assert.equal(upsertTomlTables('[mcp_servers]\nscrutifai = { url = "x" }\n', 'mcp_servers.scrutifai', '[x]\n'), null);
});

test('toml: empty or missing file', () => {
  assert.equal(upsertTomlTables(null, 'mcp_servers.scrutifai', '[mcp_servers.scrutifai]\nurl = "u"\n'), '[mcp_servers.scrutifai]\nurl = "u"\n');
});
